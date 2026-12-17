/** The CHAT use cases: a conversation's composer, queue, streaming, tool cards, errors, recovery, message actions, compaction, commands, pickers, senders and PI runtimes. */
import type { UseCase } from "./types.ts";

const cases: UseCase[] = [
  {
    id: "CHAT-001",
    title: "Send a message and watch the reply stream",
    behaviour:
      "Send message posts the draft: the header reads Running, thinking and tool activity stream in, and the rendered Markdown reply arrives once. The header returns to Idle and the composer is ready again.",
    spec: [
      "SPEC.md#live-chat-projection",
      "docs/api.md#post-__huisessionsidprompt",
    ],
    surfaces: [
      "route:POST /__hui/sessions/:id/prompt",
      "row:messages",
      "item:message",
    ],
    journeys: ["chat-composer", "message-metadata"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-002",
    title: "Send, steer and enqueue with the keyboard",
    behaviour:
      'On a keyboard device plain Enter sends (or steers while a run is busy), Shift+Enter adds a line and Command/Ctrl+Enter queues a follow-up; with the modifier-Enter preference plain Enter is a line break. While busy, the empty composer\'s placeholder names the shortcuts ("↵ adds to this run · ⌘↵ queues for later", Ctrl+↵ off Apple platforms).',
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: ["appearance:chat.sendShortcut"],
    journeys: ["slash-commands"],
    web: "required",
    phone: { excluded: "A keyboard-only affordance; Send message, and Enqueue in the held Send button's menu (CHAT-001, CHAT-005, CHAT-006) is the visible control.", decision: "SPEC.md#keyboard-only-affordances-stay-on-the-web-2026-10-21" },
  },
  {
    id: "CHAT-003",
    title: "See what the agent is doing while it works",
    behaviour:
      "While a turn runs, a working indicator names the current step: Running command… while a shell command runs, Working… while another tool runs and Writing response… while the reply streams. The line rolls from one phase to the next rather than being replaced, and it disappears when the turn settles, leaving the full reply.",
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: [],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-004",
    title: "Stop a running turn",
    behaviour:
      "The composer spends one primary action, never two: while a run is busy and the draft is empty that action is Stop, and a draft holding words turns it back into the send control. Stop ends the run: the session returns to Idle, Stop disappears, the composer's one action is the conversation's call again and the next message is answered normally.",
    spec: [
      "SPEC.md#live-chat-projection",
      "docs/api.md#post-__huisessionsidabort",
    ],
    surfaces: ["route:POST /__hui/sessions/:id/abort"],
    journeys: ["chat-composer"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-005",
    title: "Steer a running turn",
    behaviour:
      'While a run is busy, the send button ("Steer message; touch and hold to enqueue") adds the text to the queue as a read-only row with a Steer badge, and the composer stays free for the next draft. PI takes it before its next model call, and it appears as a user turn in the transcript before the reply it causes.',
    spec: [
      "SPEC.md#live-chat-projection",
      "docs/api.md#post-__huisessionsidsteer",
    ],
    surfaces: ["route:POST /__hui/sessions/:id/steer"],
    journeys: ["chat-composer"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-006",
    title: "Queue a follow-up for after the run",
    behaviour:
      "Holding the send button during a busy run opens a menu with Enqueue, which adds the text as a Follow up row above the composer. Follow-ups run in order once the current run settles, each appearing as a user turn when it is sent, until the queue is empty and the session is Idle.",
    spec: [
      "SPEC.md#live-chat-projection",
      "docs/api.md#post-__huisessionsidfollow-up",
    ],
    surfaces: ["route:POST /__hui/sessions/:id/follow-up"],
    journeys: ["chat-composer"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-007",
    title: "Edit or remove a queued follow-up",
    behaviour:
      "Edit queued message (or a double click) turns a follow-up row into a focused editor with Save queued message and Cancel edit; saving replaces the text that will be sent. Remove queued message drops the row. Steer rows cannot be edited, and a failed change shows an error toast.",
    spec: [
      "SPEC.md#live-chat-projection",
      "docs/api.md#post-__huisessionsidqueue",
    ],
    surfaces: ["route:POST /__hui/sessions/:id/queue"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-008",
    title: "Reorder queued follow-ups",
    behaviour:
      "With two or more follow-ups queued, dragging a row by its Reorder queued message handle onto another row moves it there, and the follow-ups are then sent in the new order.",
    spec: [
      "SPEC.md#live-chat-projection",
      "docs/api.md#post-__huisessionsidqueue",
    ],
    surfaces: ["route:POST /__hui/sessions/:id/queue"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-009",
    title: "Reorder and edit the queue with the keyboard",
    behaviour:
      "A Reorder queued message handle advertises ArrowUp and ArrowDown as its keyboard shortcuts, and either key on a focused handle moves that follow-up one place. In the inline editor Enter saves and Escape cancels without changing the row.",
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: [],
    web: "required",
    phone: { excluded: "A keyboard-only affordance; dragging the handle and the Save and Cancel buttons (CHAT-007, CHAT-008) is the visible control.", decision: "SPEC.md#keyboard-only-affordances-stay-on-the-web-2026-10-21" },
  },
  {
    id: "CHAT-010",
    title: "Send a queued follow-up now",
    behaviour:
      "During a busy run, Steer queued message on a follow-up row moves it into the steering queue, so PI takes it before its next model call instead of after the run.",
    spec: [
      "SPEC.md#live-chat-projection",
      "docs/api.md#post-__huisessionsidqueue",
    ],
    surfaces: ["route:POST /__hui/sessions/:id/queue"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-011",
    title: "Keep an unsent draft in each session",
    behaviour:
      "Text and attachments typed into a session's composer stay with that session when switching chats and after a reload, and the sidebar marks sessions that hold a draft. A successful send clears only that session's draft.",
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: [],
    journeys: ["message-metadata", "slash-commands"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-012",
    title: "Get the draft back when a send fails",
    behaviour:
      'While a send waits for the gateway, the textarea, attachment picker, removal controls and send button stay disabled. If the gateway rejects it, the turn shows "Not sent — draft recovered.", the exact text and attachments return to the composer once, ahead of anything typed since, and an error toast says why; resending a send the gateway already took does not run it twice.',
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: ["route:POST /__hui/sessions/:id/prompt"],
    journeys: ["chat-composer"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-013",
    title: "Attach images and files to a message",
    behaviour:
      "Add attachment offers Take photo, Photo and File. Images show as thumbnails and files by name, each with Remove <name>; an image alone can be sent, and with only a file attached Send message opens. The sent turn shows the images as thumbnails that open in the media viewer and the files by their original names, each with Open <name>, which downloads it under that name. They survive a reload without exposing stored paths.",
    spec: ["SPEC.md#live-chat-projection", "docs/api.md#shapes"],
    surfaces: [
      "route:POST /__hui/sessions/:id/prompt",
      "route:GET /__hui/sessions/:id/attachments/:message/:image",
      "route:GET /__hui/sessions/:id/attachments/:message/files/:file",
    ],
    journeys: ["chat-composer"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-014",
    title: "Get told when attachments break the limits",
    behaviour:
      'Adding a ninth attachment, a file over 12 MB, more than 16 MB in total or a name with path separators or control characters shows an error toast and sends nothing. A size refusal names the file or the total and points at the Files pane, which takes larger files up to 2 GB each: "<name> is larger than 12 MB. Larger files can go in the Files pane, which takes up to 2 GB each." or "Attachments must be 16 MB or less in total. Larger files can go in the Files pane, which takes up to 2 GB each." A conversation on a remote worker gets the limit sentence alone, with no Files pane advice, because the Files pane is not available there: "<name> is larger than 12 MB." or "Attachments must be 16 MB or less in total." A ninth says "At most 8 attachments may be sent at once. Send the rest in another message." Names with spaces and Unicode are accepted. With more attachments than fit, a row of chips scrolls inside the composer card: every chip is cut at the inner edge of the composer card, a fade at the end of the row says more chips sit past it, and a chip scrolled into view can still be removed.',
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: [],
    journeys: ["chat-composer"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-015",
    title: "Reload during a turn without losing or repeating text",
    behaviour:
      "Reloading or reopening a chat while its turn streams shows Running with everything streamed so far. The rest of the reply continues from there and ends with exactly one copy of the text, then Idle.",
    spec: [
      "SPEC.md#live-chat-projection",
      "docs/api.md#post-__huisessionsidconnect",
    ],
    surfaces: [
      "route:POST /__hui/sessions/:id/open",
      "route:POST /__hui/sessions/:id/connect",
    ],
    journeys: ["chat-composer", "position-rail"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-016",
    title: "Keep drafting while HUI cannot reach the session",
    behaviour:
      "While HUI cannot reach a session, one status line under the composer names why, the chat carrying no second copy of it, and the composer reads as usual: its draft stays, sending waits, and once the session is back the draft sends.",
    spec: [
      "SPEC.md#live-chat-projection",
      "docs/api.md#post-__huisessionsidconnect",
    ],
    surfaces: [
      "route:POST /__hui/sessions/:id/connect",
      "route:POST /__hui/workers/:id/connect",
    ],
    journeys: ["interrupted-recovery", "message-metadata"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-017",
    title: "Leave a running chat and come back to it",
    behaviour:
      "Opening another chat or New Session does not stop a running turn; the sidebar row keeps showing it running. When it settles in the background its row gets the accent unread dot, which survives a gateway restart and clears once the chat is opened and shows the finished reply.",
    spec: [
      "SPEC.md#live-chat-projection",
      "docs/api.md#get-__huisessionsevents",
    ],
    surfaces: ["route:GET /__hui/sessions/events"],
    journeys: ["interrupted-recovery"],
    web: "required",
    phone: "backlog",
  },
  {
    id: "CHAT-018",
    title: "Recover a run cut off by a gateway restart",
    behaviour:
      "After the gateway restarts mid-turn, the open chat reconnects by itself and the run carries on: a Durable session resumes its own checkpointed run, and a session on PI's worker gets a recovery turn that repeats the request and tells the agent to check the transcript and workspace first. The header returns to Running and the reply finishes without manual action.",
    spec: [
      "SPEC.md#live-chat-projection",
      "SPEC.md#new-sessions-run-on-pi-durable",
    ],
    surfaces: [],
    journeys: ["interrupted-recovery"],
    web: "required",
    phone: "backlog",
  },
  {
    id: "CHAT-019",
    title: "Continue an interrupted run by hand",
    behaviour:
      'When automatic recovery gives up, the composer shows "Previous run interrupted" with Continue run. Continue run starts the recovery turn and the notice goes away; a rejection shows an error toast.',
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: ["route:POST /__hui/sessions/:id/continue"],
    journeys: ["interrupted-recovery"],
    web: "backlog",
    phone: "backlog",
  },
  {
    id: "CHAT-020",
    title: "See a run error and continue from it",
    behaviour:
      'A run that ends on a provider or runtime error keeps the error inside its activity trail\'s Steps list and shows an alert card above the composer with the message (Details for a long one), Copy error, Continue and Dismiss error. On Pi Durable, Continue resumes directly on the existing context without appending a synthetic user message and the card goes; Dismiss error hides it for this page load only, so a reload shows it again until a new turn starts.',
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: ["route:POST /__hui/sessions/:id/continue", "item:error"],
    journeys: ["chat-composer"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-021",
    title: "See a failed chat action as a dismissible toast",
    behaviour:
      "A failed chat action (a rejected Continue, model switch, queue change, rewind or copy) shows its error in a toast in the top trailing corner, below the header and inside the viewport on a phone, instead of a note in the page. Dismiss notification closes it, and repeating the action shows it again.",
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: [],
    journeys: ["continue-error-toast"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-022",
    title: "Continue a conversation without a prompt",
    behaviour:
      'A session on PI\'s SDK worker shows Continue ("Continue without a prompt") in the header, disabled while the transcript is empty or a run is busy. When the branch already ends with a finished reply, it sends one explicit continuation prompt ("Continue from where you left off. …") and the agent answers it. A Pi Durable session keeps its header free of Continue and resumes prompt-free through its recovery card, error notice Continue, or Dashboard Resume.',
    spec: ["SPEC.md#behaviour", "SPEC.md#new-sessions-run-on-pi-durable"],
    surfaces: ["route:POST /__hui/sessions/:id/resume"],
    journeys: ["rewind-continue", "continue-error-toast"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-023",
    title: "Read a turn's activity in its activity trail",
    behaviour:
      'The thinking, tool calls and errors between two messages draw one always-visible compact activity trail: one WAI-ARIA disclosure per stretch ("activity-trail-group") — a plain button ("activity-trail") with aria-expanded over a sibling Steps region, so no control ever nests inside another — never two, and closed it draws nothing under its summary line: no chip row, no model row, no mini step bar, no step row and no scroll region. While the stretch runs the disclosure button carries the breathing H mark and rolling working label ("Agent activity: …"), the newest running call\'s own phrase beside it when that differs ("· Running npm test"), the ticking clock and the counted kinds; the separate working indicator row is suppressed while the trail is newest and the phase is a running tool, thinking or working, while a writing turn or memory phase keeps that row and the trail names the running call itself. Once settled the line reads what it did: "Thought for <time>" or "Reasoning" for thought alone, "Worked for <time>" or "Used N tools" for work, then "· counts" ("· 1 edit, 1 read"), with no clock invented when nothing was measured. A failed call or error marks the button itself "failed" (or "N failed") without opening anything. Opening the disclosure draws, inside one body, a row of up to three deduplicated proved chips ("activity-trail-chips") first — a file link that opens in Files, a "PR #580" or "Issue #12" link that opens in a new tab, and a session chip that opens that chat — with no sources toggle and no "No sources" footer, so clicking a chip or its padding never folds the trail — then the attributed "Models" list above the "Steps" region when the transcript attributed work to a model (never a fallback to the page\'s current selection): each model\'s header row shows its provider mark, name, four-bar effort meter, tensed role word (the live verb while it runs, the past-tense word once settled) and time, with its proportional colored mini step bar (role="img", named "<model> steps") and its facts line (provider, step count, tokens and cost when measured, effort word when attributed) directly visible — no extra click. Directly below it sits one capped (the shorter of 420px and 58vh), focusable "Steps" region (role="group" aria-label="Steps") that lands on its newest work and lists one row per step in transcript order (reasoning, read, command, edit, write, other calls) with its kind icon (the configured tool icon or emoji when set), tensed label ("Read fixture.txt", "Ran echo folded"), attributed model mark, measured duration and Done, Failed or running status. A row opens its own body — the reasoning\'s Markdown with its measured metrics, an error\'s alert, or the call\'s own card with its Copy output — and folds again without folding the list. Escape closes the innermost open step body first and the disclosure after that, restoring focus to its disclosure button; the trail paints no blur behind it, its controls carry no native title, coarse pointers get full-size targets, and reduced motion turns every shimmer, spinner and transition off. Inside an opened generic call\'s body, Input and Output are separate blocks, each with its own copy button (Copy input, Copy output), and a block taller than its cap opens with Show all, folding back with Show less.',
    spec: [
      "SPEC.md#behaviour",
      "SPEC.md#every-assistant-message-stays-in-sight-2026-10-19",
    ],
    surfaces: [
      "row:activity",
      "tool:edit",
      "tool:write",
      "item:thinking",
      "item:tool",
    ],
    journeys: ["chat-composer", "message-metadata"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-024",
    title: "Keep every assistant message in sight",
    behaviour:
      'A message the agent writes in the middle of its turn, before more tool calls, keeps its own row with working links once the turn ends, live and after a reload; only the activity between messages is an activity trail with its settled wording ("Worked for …" or "Thought for …"), whose opened disclosure lists the call\'s own row and body.',
    spec: ["SPEC.md#every-assistant-message-stays-in-sight-2026-10-19"],
    surfaces: ["row:messages", "row:activity"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-025",
    title: "Inspect a read tool call",
    behaviour:
      'A read call shows as a row named after its target ("Read <target>"), marked Completed once it finishes; expanding it shows the file reference and the content PI read.',
    spec: ["SPEC.md#behaviour"],
    surfaces: ["tool:read", "item:tool"],
    journeys: ["chat-composer", "durable-extensions", "sdk-backend"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-026",
    title: "Inspect a command tool call",
    behaviour:
      "A shell command shows as a row with a bounded, shell-aware preview of the command. Expanding it shows the full command and its output in a terminal block with Running, Completed or failed, and the output copies from its context menu.",
    spec: ["SPEC.md#behaviour"],
    surfaces: ["tool:bash", "tool:powershell", "item:tool"],
    web: "required",
    phone: "backlog",
  },
  {
    id: "CHAT-027",
    title: "Inspect a codemode script",
    behaviour:
      'A codemode call is one card whose row names the tools the script called ("read ×3, bash") with a failed or "N failed" badge and its wall time once it ends. Expanded, it shows the script, one row per call in order with status, arguments, duration and error, and the output the model got, with a Full output reference when PI cut it; calls fill in live and never appear as separate tool rows.',
    spec: ["SPEC.md#behaviour"],
    surfaces: ["tool:codemode", "item:tool"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-028",
    title: "Inspect any other tool call",
    behaviour:
      'A tool without its own card, including one a PI extension adds, shows its name and Running, Completed or Failed. Expanded, it lists its Input and Output ("No output" when empty), with Copy output.',
    spec: ["SPEC.md#behaviour"],
    surfaces: ["tool:grep", "tool:find", "tool:ls", "item:tool"],
    journeys: ["durable-extensions"],
    web: "required",
    phone: "backlog",
  },
  {
    id: "CHAT-029",
    title: "See a failed tool call keep its error",
    behaviour:
      "A read that fails is marked failed on its row, and expanding it shows a Tool error block with the error, live and after a reload.",
    spec: ["SPEC.md#behaviour"],
    surfaces: ["item:tool"],
    journeys: ["chat-composer"],
    web: "required",
    phone: "backlog",
  },
  {
    id: "CHAT-030",
    title: "Copy a message",
    behaviour:
      "A reply's Copy response button copies its text and turns to Copied; a message from a bot or session has Copy message. A sent user message copies from its context menu (Copy as markdown, Copy selection, Copy code); a failed clipboard write says \"Copy failed — retry\", and on touch and narrow layouts the latest reply's Copy response is visible and works on the first tap.",
    spec: ["SPEC.md#behaviour"],
    surfaces: [],
    journeys: ["chat-composer", "message-metadata", "clipboard-fallback"],
    web: "required",
    phone: "backlog",
  },
  {
    id: "CHAT-031",
    title: "Use message actions from the keyboard",
    behaviour:
      "On a focused message the context-menu key or Shift+F10 opens its copy menu. Footer action tooltips (Reply, Copy, Rewind, Fork from here) appear on keyboard focus, and Escape dismisses a tooltip without stopping the run.",
    spec: ["SPEC.md#behaviour"],
    surfaces: [],
    journeys: ["message-metadata"],
    web: "backlog",
    phone: { excluded: "A keyboard-only affordance; the message's context menu and footer buttons (CHAT-030, CHAT-032) is the visible control.", decision: "SPEC.md#keyboard-only-affordances-stay-on-the-web-2026-10-21" },
  },
  {
    id: "CHAT-032",
    title: "Reply to a message",
    behaviour:
      "Reply to message appends the message as an editable Markdown quote to whatever draft is already there and moves focus to the end of the composer, without sending anything.",
    spec: ["SPEC.md#behaviour"],
    surfaces: [],
    journeys: ["message-metadata"],
    web: "required",
    phone: "backlog",
  },
  {
    id: "CHAT-033",
    title: "See when a message was sent and what it cost",
    behaviour:
      'Each message footer shows a relative time ("just now", then "1m ago") whose tooltip gives the exact completion or creation time. A finished model call\'s own line reads its output tokens, duration, the decode speed HUI measured for that request and its time to first token, with a disclosure naming the same speed and first-token rows beside the input, cache tokens and reported cost, once per call; a call HUI timed no first token of keeps the line it had. Tool cards show their own duration, measured per call by both Durable and PI\'s worker, and a call that reports no timing shows none. Live timings survive a reconnect but not a runtime restart.',
    spec: ["SPEC.md#behaviour"],
    surfaces: [],
    journeys: ["message-metadata"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-034",
    title: "Rewind to an earlier message",
    behaviour:
      'Rewind to here on a settled user message acts at once, without a dialog: the message and everything after it leave the transcript and its exact text and attachments return to the focused composer, with "Message restored to the composer. The previous branch is kept.". It works while a run is busy by stopping it first, and is not offered on messages from bots or sessions, on unsent prompts. In a bot\'s chat a rewind keeps the bot and its memory to the kept branch (the abandoned branch is forgotten), and a rewind before its first message clears the chat.',
    spec: ["SPEC.md#behaviour", "docs/api.md#post-__huisessionsidrewind"],
    surfaces: ["route:POST /__hui/sessions/:id/rewind"],
    journeys: ["rewind-continue", "compaction-rewind"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-035",
    title: "Fork a Durable session from a reply",
    behaviour:
      'Fork into a new session from here on a finished reply opens Fork from here. In a Git checkout it offers New worktree (the default, with a Branch suffix) or Same checkout; outside Git or on a remote worker it says the fork works in the same folder. Fork opens "<title> (fork)" in the same group with the history up to that reply and the source\'s model and reasoning, while the source keeps running as it was; a failure keeps the dialog open with its reason and removes any worktree it made.',
    spec: ["SPEC.md#behaviour", "docs/api.md#post-__huisessionsidfork"],
    surfaces: [
      "route:POST /__hui/sessions/:id/fork",
      "route:GET /__hui/git-checkout",
    ],
    web: "required",
    phone: "backlog",
  },
  {
    id: "CHAT-036",
    title: "Compact a session with /compact",
    behaviour:
      '/compact with optional focus text summarizes older context: a "Context compacted · from N tokens" divider follows the last turn, every earlier turn stays visible above it, and Show summary expands the summary, whose last line names `session_transcript` as the tool that reads the turns the summary replaced. A Durable session stays Idle throughout; /compact with attachments is refused.',
    spec: [
      "SPEC.md#behaviour",
      "SPEC.md#new-sessions-run-on-pi-durable",
      "docs/api.md#post-__huisessionsidcompact",
    ],
    surfaces: [
      "command:compact",
      "route:POST /__hui/sessions/:id/compact",
      "row:compaction",
      "item:compaction",
    ],
    journeys: ["compaction-rewind"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-037",
    title: "Keep working while a Durable session compacts",
    behaviour:
      'While a Durable session compacts, a live "Compacting context…" divider offers Cancel compaction; the header stays Idle, there is no Stop, the context meter\'s tray reads "Compacting…" beside the disabled Compact now, and new messages are answered at once below it. The divider turns into Context compacted when the summary lands, and Cancel compaction ends it as "Compaction cancelled" with no marker.',
    spec: [
      "SPEC.md#behaviour",
      "SPEC.md#new-sessions-run-on-pi-durable",
      "docs/api.md#delete-__huisessionsidcompact",
    ],
    surfaces: [
      "route:DELETE /__hui/sessions/:id/compact",
      "route:POST /__hui/sessions/:id/compact",
    ],
    journeys: ["compaction-rewind"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-038",
    title: "Compact a session on PI's worker",
    behaviour:
      'In a session on PI\'s worker, compaction holds the run: the live "Compacting context…" divider replaces the working indicator ("Context is full · compacting…" after an overflow), the header reads Running and Stop is offered. Messages sent meanwhile join the queue and are sent once it ends; Stop ends it as "Compaction cancelled" with no marker.',
    spec: ["SPEC.md#behaviour"],
    surfaces: [
      "route:POST /__hui/sessions/:id/compact",
      "route:POST /__hui/sessions/:id/follow-up",
      "route:POST /__hui/sessions/:id/abort",
    ],
    journeys: ["compaction-rewind"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-039",
    title: "Check context usage and compact from the meter",
    behaviour:
      'The context ring ("Context window: N% used") opens Context usage with HUI\'s Context Window card: the model tag while the session reports a model, the used-of-window figure with its occupancy percent, a field of 216 cells, and the estimated split between System prompt, Tool definitions (with its tool count), Conversation (with its message count) and Summarized conversation as rows of tokens and percent, labelled "Category breakdown is estimated". The tray under the rows reads how much room the window has left ("9.0k left") beside Compact now, disabled while busy and absent in a bot\'s chat; pressing it keeps the popover open after the compaction and the rewritten split then shows Summarized conversation. The spend follows the card: Session total for a Durable session, what every model call it made cost with compaction summaries and tool-side calls included, updated while the run streams as the ledger records each call and otherwise when it was last read; it says "No calls recorded yet" while the ledger holds none. The same popover carries the latest request HUI measured from its own stream: its Speed and TTFT, then the estimated prompt (Prefill) rate, the cache hit share, and the call\'s tokens, duration and status. A runtime that reports no total shows the latest run\'s input and output tokens and estimated cost instead, and a bot\'s chat also shows Bot cost, the total its panel keeps for the bot\'s chat, its subagents and its memory summaries, or where that total is kept when the bot runs on a worker. When there is nothing new to summarize, a "Compaction failed" divider shows the reason while idle and goes away when the next turn starts.',
    spec: ["SPEC.md#behaviour", "docs/api.md#post-__huisessionsidcompact"],
    surfaces: ["route:POST /__hui/sessions/:id/compact"],
    journeys: ["compaction-rewind"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-040",
    title: "Rewind across a compaction",
    behaviour:
      "On PI's worker, rewinding to a turn the summary kept verbatim keeps the divider and the next request carries the summary; rewinding to a summarized turn removes the divider and the next request carries the original turns. In a Durable session any rewind before the summary removes the divider, because the fork holds the history up to that point.",
    spec: ["SPEC.md#behaviour", "SPEC.md#new-sessions-run-on-pi-durable"],
    surfaces: ["route:POST /__hui/sessions/:id/rewind", "row:compaction"],
    journeys: ["compaction-rewind"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-041",
    title: "Clear a session with /clear",
    behaviour:
      '/clear, listed as "Clear this session\'s context and start a fresh PI transcript", keeps the same sidebar row and title, empties the transcript to Start a conversation and says "Session context cleared."; the old transcript is kept on disk. With arguments or attachments it says "Use /clear without arguments or attachments.", while work is active "Finish or stop active work before clearing the session.", and a bot\'s chat lists and runs it too: the bot\'s memory empties with the transcript.',
    spec: [
      "SPEC.md#live-chat-projection",
      "docs/api.md#post-__huisessionsidclear",
    ],
    surfaces: ["command:clear", "route:POST /__hui/sessions/:id/clear"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-042",
    title: "Reload a session's extensions and skills with /reload",
    behaviour:
      '/reload while idle says "Reloaded extensions, skills, prompts and context files." and the command menu then lists newly added skills and commands, with the transcript, model and thinking level unchanged. Arguments, attachments or active work are refused with a message, as for /clear. On New Session it re-reads the folder\'s extensions and templates and says the same without starting a session, and /clear, /compact, /btw and /side are refused there because they act on a conversation.',
    spec: [
      "SPEC.md#new-sessions-run-on-pi-durable",
      "docs/api.md#post-__huisessionsidreload",
    ],
    surfaces: ["command:reload", "route:POST /__hui/sessions/:id/reload"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-043",
    title: "Ask a side question with /btw or /side",
    behaviour:
      '/btw <question> (or /side) opens a Side chat rail, "Ephemeral · <model>", that shows "Asking utility model…" and then the answer, noting "This exchange is not added to the main transcript."; nothing enters the conversation, and Close side chat closes it. A bare /btw explains the expected form, attachments are refused and a failure shows inside the rail.',
    spec: [
      "SPEC.md#live-chat-projection",
      "docs/api.md#post-__huisessionsidbtw",
    ],
    surfaces: [
      "command:btw",
      "command:side",
      "route:POST /__hui/sessions/:id/btw",
    ],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-044",
    title: "Browse a project's commands before the first prompt",
    behaviour:
      "On New Session, typing / in the first message lists the skills its session will start with at once and, as soon as the gateway has read the folder's PI setup, its plugin actions and prompt templates too, including those the folder's own .pi directory adds and leaving out a plugin HUI disabled. Start session & browse commands starts the session without a model call, keeps the / draft, focuses Message and opens the same menu in the session.",
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: ["route:POST /__hui/sessions", "route:GET /__hui/pi/commands"],
    journeys: ["slash-commands", "command-references"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-045",
    title: "Find and pick a command in the / menu",
    behaviour:
      'Typing / opens one menu grouped as HUI, Plugin actions, Skills, Prompt templates and Files and folders, narrowed as you type, with "No matching commands or paths." when nothing matches. Clicking or tapping an entry inserts it with a trailing space without sending: skills and plugin actions as $name, templates as /name. Typing $ lists only skills and plugin actions, and the menu stays inside the viewport and scrolls on a phone.',
    spec: [
      "SPEC.md#live-chat-projection",
      "docs/api.md#get-__huisessionsidcommands",
    ],
    surfaces: ["route:GET /__hui/sessions/:id/commands"],
    journeys: ["slash-commands", "command-references", "durable-extensions"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-046",
    title: "Navigate the command menu with the keyboard",
    behaviour:
      "In the / or $ menu, ArrowDown and ArrowUp move across groups and wrap, with the highlight matching the active option; Enter or Tab completes the entry without sending, and Escape closes the menu leaving the draft as typed.",
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: [],
    journeys: ["slash-commands", "command-references"],
    web: "required",
    phone: { excluded: "A keyboard-only affordance; tapping a menu entry (CHAT-045) is the visible control.", decision: "SPEC.md#keyboard-only-affordances-stay-on-the-web-2026-10-21" },
  },
  {
    id: "CHAT-047",
    title: "Recover when the command catalog fails to load",
    behaviour:
      'While the catalog loads, the menu shows "Loading commands…" and Enter cannot submit the bare /. If the request fails, the menu shows the error with Retry commands, which reloads the catalog without losing the draft.',
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: ["route:GET /__hui/sessions/:id/commands"],
    journeys: ["slash-commands"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-048",
    title: "Run a skill or a prompt template",
    behaviour:
      "Sending a message that starts with a skill ($name or /skill:name) or a prompt template (/name with arguments) has the runtime expand it, and a normal reply follows; in a Durable session a skill named later in the message with $ is applied too, while an unknown $word stays literal. Skills and templates can be queued during a busy run, and a skill turned off in HUI is reported as disabled with the session left Idle.",
    spec: [
      "SPEC.md#live-chat-projection",
      "SPEC.md#pi-package-and-skill-mutations",
    ],
    surfaces: ["route:POST /__hui/sessions/:id/prompt"],
    journeys: ["slash-commands", "command-references", "sdk-backend"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-049",
    title: "Run a plugin action",
    behaviour:
      'Sending a plugin action (/check-status or $check-status with arguments) runs the extension without a model turn: its notice appears as a toast ("Extension executed: …"), no message is added and the composer unlocks with the session Idle. During a busy run the menu notes "Run extension commands after this turn.".',
    spec: [
      "SPEC.md#live-chat-projection",
      "SPEC.md#new-sessions-run-on-pi-durable",
    ],
    surfaces: ["route:POST /__hui/sessions/:id/prompt"],
    journeys: ["slash-commands", "command-references", "durable-extensions"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-050",
    title: "Complete a file path from the composer",
    behaviour:
      'Typing @, ./, ../, ~/ or an absolute path after a space, or an absolute prefix such as /bin/ at the start, lists matching files and folders (workspace-relative for @). Choosing a folder keeps the list open inside it, choosing a file inserts it in place of the typed token and closes the list, and a failed lookup offers Retry paths. New Session\'s prompt offers the same Local paths list after @ for the project directory, with "Loading local paths…" or "No matching local paths.".',
    spec: [
      "SPEC.md#live-chat-projection",
      "docs/api.md#get-__huilocal-pathscwddirectoryqpath-prefix",
    ],
    surfaces: ["route:GET /__hui/local-paths"],
    journeys: ["command-references", "local-path-autocomplete"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-051",
    title: "Answer a PI extension's question",
    behaviour:
      'A question from a PI extension appears above the composer as a Question card with its title: choices to pick (plus "Type your own answer here" for a select), an Answer field or an editor, with Submit and Skip. Submitting or skipping closes it, clears the command bubble, returns focus to Message and lets the session settle to Idle; the composer is never left busy.',
    spec: [
      "SPEC.md#live-chat-projection",
      "docs/api.md#post-__huisessionsidquestion",
    ],
    surfaces: ["route:POST /__hui/sessions/:id/question"],
    journeys: [
      "chat-composer",
      "slash-commands",
      "durable-extensions",
      "sdk-backend",
    ],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-052",
    title: "Answer or dismiss a question with the keyboard",
    behaviour:
      "In a question card, number keys pick the matching choice, arrow keys move between choices, and Escape cancels the question with the same cleanup as Skip (focus back on Message, session Idle) without stopping the run.",
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: [],
    journeys: ["chat-composer"],
    web: "backlog",
    phone: { excluded: "A keyboard-only affordance; tapping a choice, Submit and Skip (CHAT-051) is the visible control.", decision: "SPEC.md#keyboard-only-affordances-stay-on-the-web-2026-10-21" },
  },
  {
    id: "CHAT-053",
    title: "Switch the session's model",
    behaviour:
      'The chat header\'s model chip ("Model: <name> · Thinking: <level>") opens the session\'s models and its reasoning controls in one popover. A catalog on several providers opens on the list of Providers, each row naming how many models it holds; a provider opens its own models in place, under Back to providers, while a catalog on one provider opens on its models directly. Search models searches every provider\'s models at once, matching every typed word against name, provider and ID ("SONNET anthropic" finds only Sonnet), and says when nothing matches. Choosing a model switches the session for the rest of the conversation, keeping the transcript, closes the popover and is remembered, and a model can also be switched while a run is busy, taking effect on the next model request. A failed switch shows an error toast, and without a catalog the chip says the runtime reported none and the popover offers the reasoning controls alone.',
    spec: [
      "docs/api.md#get-__huisessionsidmodels",
      "docs/api.md#post-__huisessionsidmodel",
      "docs/api.md#model-catalog-selection",
    ],
    surfaces: [
      "route:GET /__hui/sessions/:id/models",
      "route:POST /__hui/sessions/:id/model",
    ],
    journeys: ["chat-composer", "configured-models"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-054",
    title: "Change the thinking effort",
    behaviour:
      'The chat header\'s model chip names the model and the level it runs at ("Model: <name> · Thinking: <level>"), and its popover holds the reasoning controls below the list: an Effort slider (Thinking effort, Faster to Smarter) with only the current model\'s levels, Ultra only in Durable sessions. A chosen level applies live, leaves the popover open and reads on the chip, and it persists across a reload; switching to a model without that level shows the level it fits to. Changing the effort also works while a run is busy, from its next model request onward.',
    spec: ["docs/api.md#post-__huisessionsidthinking"],
    surfaces: ["route:POST /__hui/sessions/:id/thinking"],
    journeys: ["chat-composer"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-055",
    title: "Turn on a model's fast mode",
    behaviour:
      'For a model with a fast mode, the model chip\'s popover adds a Speed choice of Standard or Fast beside Effort. Fast paints the chip\'s gauge with a lightning badge, reads on its name ("Model: <name> · Thinking: <level>, fast") and keeps the popover open, and the choice stays with the session. Changing it also works while a run is busy, from its next model request onward.',
    spec: ["docs/api.md#post-__huisessionsidfast"],
    surfaces: ["route:POST /__hui/sessions/:id/fast"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-088",
    title: "Let a session run its task autonomously",
    behaviour:
      'The model chip\'s popover adds an Autonomy choice under Speed, one of Off, Plan-first or Full-auto, in the header of a Durable session, one on a worker included; New Session has no Autonomy in its popover, because the form itself carries the mode as a quiet three-way switch of Off, Plan-first and Full-auto beside the group and checkout picks, read and changed with one tap before the chip is opened. Plan-first reads on the chip ("Model: <name> · Thinking: <level>, plan-first"), full-auto reads as its own name, and the choice applies live, keeps the popover open, and stays with the session across a reload, and the three choices wait for the turn to settle while a run is busy; New Session starts on Settings\' own autonomous default, which is Off unless the operator chose Plan-first or Full-auto. The form\'s switch and the composer\'s Autonomy group both say in one sentence what the pressed mode does, under the choices — Off: "You drive: the session waits for you, and no supervisor continues it.", Plan-first: "Plans first: submits its plan and waits for you or its Chief to approve it.", Full-auto: "Full-auto: records its plan on the dashboard and carries on to completion." — and each of the three options, on the switch and in the composer, carries its own sentence as a tooltip. An Autonomous session submits its plan with submit_plan, which raises one card on the group\'s dashboard holding the plan\'s Markdown and digest and two answers, Approve and Reject, plus a box for anything else the operator wants to say. Plan-first ends its turn after the call and changes nothing until that answer arrives as a message; Full-auto records the same plan without a blocking card and carries on to a draft pull request. Approving moves the session to implementation and delivers "[hui: plan approved] Execute the approved plan." with the operator\'s words under it; rejecting delivers "[hui: plan rejected] <words>" and starts nothing; words typed without an option are delivered as any other answer. The answer never decides who owns the work: the session keeps the mode it was started with, and its board row\'s driver reports whether HUI\'s supervisor continues it or the operator does. The session carries the staff pack\'s chief-mode skill and its playbooks, and drives its task in its own checkout with its own subagents, never by creating another session. Its supervisor is the session\'s Chief or, without one, the operator, and a chief cannot see a widget, so such a session writes its plan as text; a heading names the mode and the prompt carries a ## Coordination section listing the group\'s sessions, the cards waiting on the operator and the revisions in flight. Pull requests stay drafts until the operator says otherwise.',
    spec: ["docs/api.md#post-__huisessionsidautonomous", "docs/api.md#the-coordination-tools", "SPEC.md#autonomous-mode-drives-a-session-to-a-draft-pull-request-2026-11-12", "SPEC.md#an-autonomy-plan-takes-the-form-its-change-needs-2026-11-14", "SPEC.md#autonomy-has-three-modes-and-a-plan-can-be-handed-off-2026-12-08", "SPEC.md#new-session-names-its-autonomy-mode-on-the-form-2026-12-14", "SPEC.md#new-sessions-model-picker-leaves-autonomy-to-the-form-2026-12-15"],
    surfaces: ["route:POST /__hui/sessions/:id/autonomous", "route:POST /__hui/asks/:id/answer", "tool:submit_plan", "tool:read_coordination", "tool:answer_ask", "tool:record_revision", "tool:ack_revision"],
    journeys: ["chat-composer"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-089",
    title: "Open the chat a reply names",
    behaviour:
      'A reply that writes session:<id> names another chat: once HUI\'s session list knows it, the reference becomes a chip that reads that session\'s title and status, links to /sessions/<id> and is named Open session <title> (<status>), as in Open session Referenced target (Idle). A full id and a prefix of at least 8 characters that names one session both resolve, and a plain click on the chip opens that chat in place, with Back returning to the reply. A Markdown link to the same /sessions/<id> opens it the same way. The same text in an inline code span or a fenced code block stays literal, and an id no session has stays exactly the text the reply wrote.',
    spec: ["SPEC.md#behaviour"],
    surfaces: [],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-056",
    title: "See who sent a bot's message",
    behaviour:
      "A message a bot delivers shows on the left with the bot's face, a bubble in its color and its name, which opens the bot's chat; a bot HUI no longer knows shows its @handle. The bubble shows the rendered Markdown without the [from @…] header, Copy and Reply take that text, no Rewind is offered, and a color change to the bot shows without a reload.",
    spec: ["SPEC.md#chats-show-who-sent-each-message-2026-10-16"],
    surfaces: ["row:messages"],
    journeys: ["chat-senders"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-057",
    title: "See messages from sessions, routines and triggers",
    behaviour:
      "A message from another session (a tag, sessions_send or a subagent's task from its parent) shows on the left with a chat icon and the session's title, which opens it. A routine's shows a calendar icon with its name and Routine, and a trigger's a radio icon with its name and summary, both as plain text; none of them offers Rewind.",
    spec: ["SPEC.md#chats-show-who-sent-each-message-2026-10-16"],
    surfaces: ["row:messages"],
    journeys: ["chat-senders"],
    web: "required",
    phone: "backlog",
  },
  {
    id: "CHAT-058",
    title: "See what an agent handed to a bot",
    behaviour:
      "An agent's message_bot call keeps its own row after the turn folds: \"Sent to <bot>\" (Sending to while running, Not sent to on failure, with the error) with the bot's face and the message's first paragraph. Expanding the row shows the whole message rendered.",
    spec: ["SPEC.md#chats-show-who-sent-each-message-2026-10-16"],
    surfaces: ["row:activity", "tool:message_bot"],
    journeys: ["chat-senders"],
    web: "required",
    phone: "backlog",
  },
  {
    id: "CHAT-060",
    title: "Jump through a long conversation with the position rail",
    behaviour:
      "On a wide transcript, the rail at its left edge holds one marker per user and assistant message, scrolls on its own when long and highlights the current and visible positions. Hovering a marker previews the message's role and text, clicking jumps to it and pauses auto-follow, and switching or reloading the session rebuilds the markers for that conversation.",
    spec: ["SPEC.md#behaviour"],
    surfaces: [],
    journeys: ["position-rail"],
    web: "backlog",
    phone: { excluded: "\"The desktop transcript has OpenClaw's left conversation-position rail\"; \"The rail is hidden when the transcript is too narrow/short or lacks the original left gutter, including mobile layouts.\"", decision: "SPEC.md#behaviour" },
  },
  {
    id: "CHAT-061",
    title: "Browse the position rail with the keyboard",
    behaviour:
      "With a rail marker focused, arrow keys and Home/End choose a marker and move its preview without scrolling the conversation; Enter or Space jumps to it, Escape clears the preview and returns focus, and Tab leaves the rail.",
    spec: ["SPEC.md#behaviour"],
    surfaces: [],
    journeys: ["position-rail"],
    web: "backlog",
    phone: { excluded: "\"The desktop transcript has OpenClaw's left conversation-position rail\"; \"The rail is hidden when the transcript is too narrow/short or lacks the original left gutter, including mobile layouts.\"", decision: "SPEC.md#behaviour" },
  },
  {
    id: "CHAT-062",
    title: "Read back while a reply streams and return to the latest",
    behaviour:
      "Scrolling or jumping away from the bottom while a reply streams keeps the reading position as new text arrives and shows Scroll to latest. Scroll to latest returns to the live edge and auto-follow resumes.",
    spec: ["SPEC.md#behaviour"],
    surfaces: [],
    journeys: ["position-rail"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-063",
    title: "Use PI extensions in a Durable session",
    behaviour:
      "A Durable session (header durable) loads the PI extensions its configuration names: their tools run in turns and show as tool rows, their commands appear under Plugin actions, their notifications show as notices and their dialogs as questions. The turns they produced are still there after a reload.",
    spec: ["SPEC.md#new-sessions-run-on-pi-durable"],
    surfaces: [],
    journeys: ["durable-extensions"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-064",
    title: "Compact through an extension's command",
    behaviour:
      "Running a plugin action that compacts the session (for example $fixture-compact with focus text) produces the Context compacted divider with Show summary, keeps every earlier turn visible and leaves the session Idle; the next message is answered normally.",
    spec: ["SPEC.md#new-sessions-run-on-pi-durable"],
    surfaces: ["row:compaction"],
    journeys: ["durable-extensions"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-065",
    title: "Work in a session on PI's SDK worker",
    behaviour:
      "A session on PI's worker (header pi) streams thinking, tool calls and replies, answers extension questions and runs HUI tools like a Durable one. Rewind moves PI's branch, prompt-free Continue is available and Fork from here is not offered; after a gateway restart the session stays cold until opened, then resumes from its stored transcript.",
    spec: ["SPEC.md#hui-owns-an-isolated-pi-sdk-backend-not-a-pi-fork"],
    surfaces: [],
    journeys: ["sdk-backend", "rewind-continue", "compaction-rewind"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-066",
    title: "See a message as Sending until the gateway takes it",
    behaviour:
      "Right after Send message, the user turn shows Sending… until the gateway accepts the prompt, then the turn settles in the transcript.",
    spec: [
      "SPEC.md#live-chat-projection",
      "docs/api.md#post-__huisessionsidprompt",
    ],
    surfaces: ["route:POST /__hui/sessions/:id/prompt"],
    journeys: ["chat-composer"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-067",
    title: "See a read tool call while it runs",
    behaviour:
      "While PI's read runs, its row says Running; it turns Completed when the call ends.",
    spec: ["SPEC.md#behaviour"],
    surfaces: ["tool:read", "item:tool"],
    journeys: ["chat-composer"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-068",
    title: "Copy a read tool call's output",
    behaviour:
      "The context menu of a read call's row copies the content PI read.",
    spec: ["SPEC.md#behaviour"],
    surfaces: ["tool:read"],
    web: "required",
    phone: "backlog",
  },
  {
    id: "CHAT-069",
    title: "Attach by dropping files or pasting an image",
    behaviour:
      "Dropping files on the composer or pasting an image into it attaches them as Add attachment does, with the same thumbnails, names and Remove <name>.",
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: [],
    journeys: ["chat-composer"],
    web: "backlog",
    phone: "backlog",
  },
  {
    id: "CHAT-070",
    title: "Resume a stopped or failed run without a prompt",
    behaviour:
      "On a session on PI's SDK worker whose branch ends in a stopped or failed reply, Continue reads Continuing… and resumes the agent from the last user message or tool result with no new user message.",
    spec: ["SPEC.md#behaviour"],
    surfaces: [],
    journeys: ["rewind-continue"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-071",
    title: "Open an attached image or PDF in a new tab",
    behaviour:
      "Open <name> on a sent image or PDF file opens it in a new tab instead of downloading it.",
    spec: ["SPEC.md#live-chat-projection", "docs/api.md#shapes"],
    surfaces: [
      "route:GET /__hui/sessions/:id/attachments/:message/files/:file",
    ],
    journeys: ["chat-composer"],
    web: "required",
    phone: "backlog",
  },
  {
    id: "CHAT-080",
    title: "See the busy composer's touch placeholder",
    behaviour:
      'On a touch layout, the empty composer of a busy run shows the placeholder "Add to this run…" instead of the keyboard shortcuts.',
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: [],
    web: "backlog",
    phone: "backlog",
  },
  {
    id: "CHAT-081",
    title: "Keep a newer draft when a failed send comes back",
    behaviour:
      "When a send fails after its session's draft changed elsewhere, in another pane or tab, the recovered text and attachments come back ahead of that newer draft, separated by a blank line, so neither is lost.",
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: [],
    web: "backlog",
    phone: "backlog",
  },
  {
    id: "CHAT-082",
    title: "Use the queue on a phone",
    behaviour:
      "At 390 px wide, while a run is busy with a Steer and a Follow up row queued and the draft empty, the Queued messages tray above the composer, the Message field, the composer's controls and Stop all stay on screen, and nothing overflows sideways.",
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: [],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-075",
    title: "See thinking, reading, editing and git steps named while they run",
    behaviour:
      "While the agent thinks, its folded activity reads Thinking… and the working indicator says Thinking…; while it reads, searches or lists files, edits or writes one, or runs a git tool, the indicator says Reading files…, Editing files… or Checking git….",
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: [],
    web: "backlog",
    phone: "backlog",
  },
  {
    id: "CHAT-076",
    title: "See HUI's working mark move, or stand still with reduced motion",
    behaviour:
      "While a turn runs, the working indicator shows HUI's H mark with its uprights and bridge animating; with reduced motion the mark is static.",
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: [],
    web: "backlog",
    phone: "backlog",
  },
  {
    id: "CHAT-077",
    title: "See a failed read with no output say so",
    behaviour:
      'When a read fails without any output, expanding its row shows "No output — tool failed." in place of the error.',
    spec: ["SPEC.md#behaviour"],
    surfaces: [],
    web: "backlog",
    phone: "backlog",
  },
  {
    id: "CHAT-078",
    title: "See a run error fold into the turn's activity",
    behaviour:
      "An error the run hits between the agent's messages folds into that stretch's disclosure with the thinking and tool calls around it, and expanding it shows the error.",
    spec: [
      "SPEC.md#behaviour",
      "SPEC.md#every-assistant-message-stays-in-sight-2026-10-19",
    ],
    surfaces: [],
    web: "backlog",
    phone: "backlog",
  },
  {
    id: "CHAT-079",
    title: "Follow mid-turn messages and the activity card on a phone",
    behaviour:
      "On a 390 px wide screen, messages that arrive while a turn runs and the turn's always-visible activity trail fit the width, with no sideways scrolling, and opening the trail's Steps keeps the rows and their bodies readable inside the same width.",
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: [],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-072",
    title: "Read the earlier part of a long conversation",
    behaviour:
      "A conversation of more than 50 rows opens on its latest 50, under Show earlier messages. Show earlier messages adds the rows before them without moving what is on screen, and Scroll to latest goes back to the latest 50.",
    spec: ["SPEC.md#behaviour"],
    surfaces: [],
    journeys: ["position-rail", "remote-loading"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-073",
    title: "Give a conversation a goal and manage it",
    behaviour:
      "Sending /goal <objective> empties the composer, sends the objective as the goal's first turn and shows the header actions group's Run status control reading Pursuing goal (Working while a turn runs). A clean turn ends with HUI's own continuation turn queued in the transcript. Opening the trigger shows a Goal section with Pause goal, Clear goal and Edit goal objective; Pause goal makes it Goal paused with Resume goal, naming the pause once: the panel's head is the pill's own converted word, so the Goal section head reads only its title, and the goal's own word is written in that section only while the head says another state (Working, Waiting for your answer, Helper failed or Watcher failed). Resume goal makes it Pursuing goal again, and Clear goal removes the trigger. The section reads the whole objective, its status note, when it was set and its automatic turns; Edit goal objective, a retyped objective and Save goal replace the goal and send the new objective as the next turn. It never draws a goal pill above the composer. /goal pause, /goal resume and /goal clear do the same from the composer. On New Session, /goal <objective> starts the session and gives it that goal, so the objective is its first turn, the trigger reads Pursuing goal and the goal is listed on the session, while /goal pause, /goal resume, /goal clear and a goal on a worker launch are refused there.",
    spec: ["SPEC.md#goals", "docs/api.md#post-__huisessionsidgoal"],
    surfaces: [
      "command:goal",
      "tool:update_goal",
      "route:POST /__hui/sessions/:id/goal",
    ],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-074",
    title: "Recover a silent chat connection without resending a draft",
    behaviour:
      'When an idle chat connection stops receiving frames, HUI reconnects after 40 seconds and one status line under the composer reads "Reconnecting…". The draft remains editable while sending is disabled, and returning to a compatible gateway restores the conversation and clears that line without sending the draft; the user can send it once explicitly.',
    spec: [
      "SPEC.md#offline-reading-and-connection-recovery",
      "docs/api.md#post-__huisessionsidconnect",
    ],
    surfaces: ["route:POST /__hui/sessions/:id/connect"],
    journeys: ["interrupted-recovery"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-083",
    title: "Open a marked chat link in the HUI app",
    behaviour:
      'A chat link carrying ?open=app asks the gateway to bring the macOS HUI app forward on that chat. When the app is not installed or the request fails, the page keeps the chat and shows "This chat is also in the HUI app." with Open in HUI pointing at hui://sessions/<id> (or hui://bots/<id>), and Dismiss notification removes it. Phones and the desktop window never ask.',
    spec: ["docs/api.md#post-__huiappopen"],
    surfaces: [],
    web: "required",
    phone: { excluded: "The hand-off opens HUI's macOS desktop app; the phone app has no desktop app to hand off to.", decision: "SPEC.md#desktop-distribution" },
  },
  {
    id: "CHAT-084",
    title: "Show your own icon on a tool row",
    behaviour: "A file in HUI's config directory under tool-icons/, named by chat.toolIcons for a CLI binary or a tool name (keys lowercased; flat .svg, .png, .webp, .jpg or .jpeg names up to 256 KB), replaces that call's built-in mark: the call's own step row in the activity trail's Steps list draws the image served read-only at /__hui/tool-icons/<file>, and the image is never served as a page.",
    spec: ["SPEC.md#behaviour"],
    surfaces: [],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-085",
    title: "Send steered messages now",
    behaviour: "While a long tool call holds a Durable run, Send now in the row above the queued steers stops that turn and sends every steer as one message, in queue order, so they arrive as a single user turn instead of waiting for the next model call. The row is absent when nothing is steered and on PI sessions, which keep their queue through Stop.",
    spec: ["SPEC.md#live-chat-projection", "docs/api.md#post-__huisessionsidsteer-now"],
    surfaces: ["route:POST /__hui/sessions/:id/steer-now"],
    journeys: ["chat-composer"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-086",
    title: "Jump back to the prompt you scrolled past",
    behaviour:
      'Once the row of a prompt scrolls out through the top of the transcript, a one-line pill over that edge names it ("Jump to your prompt:" and the message text) and activating it brings the prompt back to the top with the pill naming the prompt before it. The pill stays hidden while the prompt it would name is still on screen and at the top of the transcript, and it updates in place as another prompt takes over.',
    spec: ["SPEC.md#behaviour"],
    surfaces: [],
    journeys: ["position-rail"],
    web: "required",
    phone: "backlog",
  },
  {
    id: "CHAT-087",
    title: "Name a bot sender on the wide position rail",
    behaviour: 'On the wide transcript, the position rail labels a bot-delivered message "From @<handle>". The rail stays hidden in the narrow phone layout; the message itself still identifies its sender (CHAT-056).',
    spec: ["SPEC.md#behaviour", "SPEC.md#chats-show-who-sent-each-message-2026-10-16"],
    surfaces: [],
    journeys: ["position-rail"],
    web: "required",
    phone: { excluded: "The conversation-position rail is a wide-transcript control, hidden on phones; the sender on the message is shared as CHAT-056.", decision: "SPEC.md#behaviour" },
  },
  {
    id: "CHAT-090",
    title: "Open Run status by hand while a run works",
    behaviour:
      "The chat header's Run status popover never opens by itself on any window: a run, including the one a send starts, leaves it closed and never opens it, and while the control is present its pill stays the only surface for the whole run until the operator presses it. Pressing the pill grows the panel's own box out of the pill's box — the pill's own width, height and top edge, nothing scaled — to the measured panel box at the actions group's top-right: its top stays pinned while its right edge travels from the pill to that fixed edge; only the panel is painted while it travels, and the panel's first line is its own title and its own close — the pill's mark and state phrase, followed by muted middle-dot detail for a goal (unless that phrase already says goal), running or queued helpers and running watchers, never a plan count or an active count — left-aligned at the card's padding on the same 12px the rows below use, with the chevron mark keeping the pill's chevron slot at the box's right edge; left-aligned copy inside a box growing to the left would glide with that edge, so the title's copy is held through the growth (the chevron carries the first frame) and written once the box has arrived, and a close drops it with the fold's first frame. The pill is not drawn at all while the panel is out, so the two boxes never show together: the trigger keeps its box only as the popover's anchor and its aria-expanded, and the pill paints again once a close has landed. That whole first line is the close, and nothing on it is a control of its own: the pill's mark, its one state word, its count, its live dots and the head's own padding are a single button named by the copy it shows, with the chevron, pointing up in the pill's chevron slot, held at the box's right edge as its decorative mark, so a tap or press anywhere on that line — on the words or on the chevron — closes the panel, drawing the same box back into the pill before it hides and leaving the trigger focused; Escape or an outside click closes it too, and a tap on a control inside the panel's body closes nothing. A streamed frame never overrides the operator's choice or restarts the morph: their open outlives the run it was made in and every later run until they close it, and their close holds until they open it again, so no run the conversation starts opens or shuts the panel. A keyboard send that started in the composer gives the caret back to the textarea once its run starts — never over a control the operator moved to while the send posted — and that never opens the panel. A reload starts closed. A phone follows the same rule — the panel stays collapsed until its trigger is pressed — opens and closes with the same morph to the actions group's pinned top-right (none at all when the window asks for reduced motion), and the same head line closes it. The pill always prints the state phrase whole — Waiting for your answer, never an ellipsis — and on a phone it keeps its mark, unit-bearing live detail and dot-only live-work indicator on one header row.",
    spec: ["SPEC.md#run-status", "SPEC.md#run-status-opens-only-when-the-operator-opens-it-2026-11-17"],
    surfaces: [],
    journeys: ["chat-composer"],
    web: "required",
    phone: { excluded: "The shared test drives the wide layout's 1440px morph geometry, which a phone has no room for; a phone's own header is SHELL-047 and its Run status controls are the shared ones (CHAT-073, AGENT-053).", decision: "SPEC.md#run-status-opens-only-when-the-operator-opens-it-2026-11-17" },
  },
  {
    id: "CHAT-091",
    title: "Write Slack-marked Markdown in the composer and see its inline formatting in place",
    behaviour:
      "Both the active chat composer and New Session carry no formatting header and no WYSIWYG block traps: the box draws the Slack markers the operator types as formatting in place, so `*bold*`, `_italic_`, `~strike~` and `` `code` `` read as bold, italic, strikethrough and inline code with their markers hidden, except on the lines the selection touches — the caret's line, or every line a selection spans — where those markers stay visible and muted so they can be edited there. Block structure stays the literal characters typed, and the box draws it around that text: a list item's marker draws as a bullet or its own number in a hanging gutter that its wrapped lines line up under, a `> ` quote's lines carry a rule with their markers muted, a table's rows read in monospace with their pipes muted, and a fenced code block's lines draw as code — every character stays in the source. Nothing drawn changes the source: the draft and the submitted field keep every marker, and at send the Slack markers become the Markdown they mean (`**bold**`, `*italic*`, `***both***`, `~~strike~~`), so the agent and the operator's own bubble read the same words (routines and triggers stay plain text). Typing a fence line and pressing Enter closes the block below the caret at once, with the caret on the blank line between the two runs; Enter inside a fence adds a line instead of sending unfinished code, and the block's empty last line leaves it for a paragraph below, closing an open fence on that line first. On a list item Enter and Shift+Enter both continue the list (same marker, ordered number one higher), and on an item holding no text either key ends the list, as Backspace or Delete does in one press; Enter on a table row adds a row with the same cells and a row holding no text ends the table; Shift+Enter adds a line inside a quote, and an empty quote line becomes the blank line that ends the quote, so the prose typed next is its own paragraph. Cmd/Ctrl+Enter always sends or queues.",
    spec: ["SPEC.md#behaviour"],
    surfaces: [],
    journeys: ["chat-composer"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-092",
    title: "Wrap Markdown and indent lists or code fences from the composer keyboard",
    behaviour:
      "On a keyboard, Cmd/Ctrl+B, I, E and Shift+X wrap or unwrap the selection with Slack's `*`, `_`, `` ` ``, `~` markers and `[](url)` links, pasting an HTTP(S) URL over selected text creates `[text](url)`, Tab and Shift+Tab indent or outdent by two spaces inside an open code fence or on a Markdown list line while moving focus elsewhere, and Cmd/Ctrl+Z undoes cleanly.",
    spec: ["SPEC.md#keyboard-only-affordances-stay-on-the-web-2026-10-21"],
    surfaces: [],
    journeys: ["chat-composer"],
    web: "required",
    phone: { excluded: "A keyboard-only affordance: a phone has no hardware keyboard for Tab or the wrap shortcuts; the composer's own keys a phone does have are CHAT-002's.", decision: "SPEC.md#keyboard-only-affordances-stay-on-the-web-2026-10-21" },
  },
  {
    id: "CHAT-094",
    title: "Read a long tool call inside its card",
    behaviour:
      "An opened tool call taller than its cap — the shorter of 520px and 60vh — scrolls vertically inside its own card: the body is the card's one scroll region, by wheel and by the keyboard once the card has focus, so the whole command and the tail of its output are reachable instead of clipped. The card keeps that cap, a line too long for the card never widens it or overflows the page at 390px, and a call shorter than the cap draws exactly as before.",
    spec: ["SPEC.md#behaviour"],
    surfaces: [],
    journeys: ["chat-composer"],
    web: "required",
    phone: { excluded: "The shared test sets a desktop browser to 1440×900 as well as 390×844, and the wide layout is a phone's own limit; the fix is the shared stylesheet, so a phone's wrapped page scrolls the same card by touch, which this test does not prove.", decision: "SPEC.md#browser-and-wide-layout-mechanics-stay-on-the-web-2026-10-21" },
  },
  {
    id: "CHAT-098",
    title: "Send a file with no text as the whole prompt",
    behaviour:
      "With one file attached and the composer empty, Send message is enabled and posts the prompt. The sent row shows the file's card and no text bubble, and the agent's reply names the file's absolute path, so the agent can open it with its own read tool. An empty composer with nothing attached holds no Send message at all: its one primary slot is the conversation's call (CALL-033) until there is something to send.",
    spec: [
      "SPEC.md#live-chat-projection",
      "docs/api.md#post-__huisessionsidprompt",
    ],
    surfaces: [],
    journeys: ["chat-composer"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-099",
    title: "Watch a turn's activity clock, chips and steps in its activity trail",
    behaviour:
      'While a turn runs, its activity trail\'s summary line carries the working status and names the call it is on, and its total counts up on its own: a turn begun from the composer\'s Send button reads "Agent activity: …" with the newest running call beside it and a clock that has moved on a second later, with no reload. Once the turn settles the line freezes as "Worked for" (or "Thought for") with its measured span and counts, and an earlier stretch of the same turn stays settled while a later one runs. A call that failed marks the same line "failed" (or "N failed") beside the clock, so the failure is read without opening anything. Closed, the trail draws no chip, no step row and no scroll region; opening its summary draws one capped (420px, 58vh), focusable Steps scroll region that lands on its newest step, lists one row per step in transcript order, and a row opens that call\'s own body with its Copy output and folds again. The opened body starts with up to three proved chips naming what the calls proved — the file opens in Files with its full path, a GitHub link reads "PR #580" or "Issue #12" and opens in a new tab, and a session named `session:<id>` opens that chat — with no sources toggle and no "No sources" footer, so the opened settled trail\'s own session chip and the reply\'s session reference both draw, and clicking a chip or the chip row\'s own padding never toggles the fold. Escape closes the focused step body first (else the last open one), restoring focus to that step\'s toggle, and then the trail itself, restoring focus to its summary; a trail whose working status stays on the separate indicator row names the running call in its live label. The chat keeps drawing later turns after a trail that holds a session source, and at 390px the trail\'s label, failed pill and the chips its opened body starts with stay readable with no sideways scrolling.',
    spec: ["SPEC.md#behaviour"],
    surfaces: ["row:activity", "item:thinking", "item:tool", "tool:read", "tool:edit", "tool:bash"],
    journeys: ["chat-composer", "message-metadata"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-100",
    title: "Read a goal's measured attempts",
    behaviour:
      "A goal records its baseline with `record_goal_attempt` and a metric (label, unit, direction), then one hypothesis per attempt with its value and decision (kept, reverted, discarded, running); attempts cannot be edited or deleted. With Run status open the Goal section shows the metric line `energy per operation 12.84mJ/op → 1.28mJ/op · −90.0%`, which carries the unit, and a table with run, truncated hypothesis, value, delta to the baseline and decision, each number printed bare (`12.84`, `−11.56`); the best is the settled run the direction makes best, so a discarded low value never wins and a reverted worse value shows worse. The trigger and panel head read `N runs` and `best ±X%` next to the goal state, with the best fact only once a settled run beats the baseline. Closed, the panel builds no table rows. At 390px the table fits inside the Goal section's content box — its columns are fixed shares of it, so a five-character unit like `mJ/op` cannot widen a numeric column — with no sideways scrolling, and numbers use tabular figures. A goal without a metric or attempts renders as before.",
    spec: [
      "SPEC.md#goals",
      "docs/api.md#post-__huisessionsidgoal",
    ],
    surfaces: ["tool:record_goal_attempt"],
    journeys: ["chat-composer"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-101",
    title: "Dictate a prompt with the microphone",
    behaviour:
      "Both composers (a conversation's and New Session's) draw a microphone before Send, labelled Dictate. Holding it records: the label reads Stop dictation, it pulses, and the composer's status line reads Recording… release to transcribe (Opening the microphone… while the browser opens it). Letting go sends the recording to the gateway, which transcribes it with a provider PI already holds, and the label reads Transcribing with Transcribing… in the status line until the text arrives. The text goes into the draft at the caret, replacing a selection, with one leading space when it would otherwise touch a word, and the caret stays after it; the draft persists and Send enables, but nothing is ever sent by dictating. Space or Enter on the focused microphone starts a recording that the next press ends (the status line reads Recording… press again to transcribe), for a long prompt. A press shorter than a third of a second is a tap and records nothing. Escape in the composer cancels a dictation under way: nothing is transcribed, nothing is inserted and the draft is as it was. A failure shows its sentence in the status line (Dictation failed. Try again., or the gateway's own words when it explained a refusal), keeps the draft as it was and leaves the microphone ready. The microphone is disabled, with the reason in HUI's tooltip, while no provider can transcribe (the gateway's own sentence), while a call uses the microphone (A call is using the microphone.) and while a recording is being transcribed. A bot's call view has no dictation. The phone is excluded: the phone app grants the microphone itself and the headless phone targets have no capture device to grant, so the hold and its transcript are proved on the web with Chromium's fake microphone.",
    spec: [
      "SPEC.md#dictation-is-the-operators-microphone-and-a-provider-the-gateway-already-holds-2026-12-03",
      "docs/api.md#get-__huitranscriptions",
      "docs/api.md#post-__huitranscriptions",
    ],
    surfaces: [
      "route:GET /__hui/transcriptions",
      "route:POST /__hui/transcriptions",
    ],
    journeys: ["chat-composer"],
    web: "required",
    phone: { excluded: "The phone app grants the microphone itself and the headless phone targets have no capture device to grant: a hold and its transcript are proved on the web with Chromium's fake microphone.", decision: "SPEC.md#dictation-is-the-operators-microphone-and-a-provider-the-gateway-already-holds-2026-12-03" },
  },
  {
    id: "CHAT-102",
    title: "Rewrite the draft prompt with the utility model",
    behaviour:
      'A draft holding words draws Rewrite beside the microphone, in a conversation and on New Session. Tapping it asks Settings\' utility model to deepen that draft: the button draws the orbiting dots with aria-busy and "Rewriting your prompt…" while the composer stays editable, and nothing is sent. The answer then replaces the draft in the same box, with the caret at its end, and the composer offers "Prompt rewritten · Undo": one tap puts the exact original back. A rewrite that fails leaves the draft as it was and names why in the composer\'s error card, with Retry.',
    spec: [
      "SPEC.md#live-chat-projection",
      "docs/api.md#post-__huipromptimprove",
    ],
    surfaces: ["route:POST /__hui/prompt/improve"],
    journeys: ["chat-composer"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-103",
    title: "Read a turn a compaction dropped",
    behaviour:
      'After a compaction summarizes a conversation\'s older turns, the model still reaches them through `session_transcript`. It searches with a phrase, and the chat draws that call on the run\'s own row: opened, the card names the tool, shows the query it sent and answers with `{ "query": …, "matches": [{ "id", "role", "excerpt" }], "more", "partial" }` — matching turns newest first, each with its id, whose words they are, and a short excerpt of its text, `"more": true` when older matches were left out (false here), and `"partial": false` because the scan reached the start of this conversation instead of stopping at its newest 2,000 turns, where older turns would not have been searched at all. Reading one by the id the card showed draws a card whose answer is `{ "id", "role", "text", "truncated" }`: that turn\'s own text, the same id and role, and `"truncated": false` when nothing was cut. The turns a compaction dropped from what the model is given stay readable this way, and every answer is this conversation\'s own: the excerpt is the dropped turn\'s own words, and no other conversation\'s turn is in it.',
    spec: ["SPEC.md#behaviour", "docs/api.md#pi-session-coordination-tools"],
    surfaces: ["tool:session_transcript"],
    journeys: ["compaction-rewind"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-104",
    title: "Queue a follow-up with attachments",
    behaviour:
      'A message queued while a run is busy keeps what the operator attached: its Follow up row draws them above the text as one "Attachments" group, a chip per file named by the file — the image as "shot.png" and the PDF under its own name — so the operator reads what the queued message will send before the run ends. Once the run settles the queued message is sent with its image and file, and its turn shows them like any other prompt: the image as a thumbnail and the file as its card with Open <name>. The session then returns to Idle and the queue is gone.',
    spec: [
      "SPEC.md#live-chat-projection",
      "docs/api.md#post-__huisessionsidfollow-up",
    ],
    surfaces: ["route:POST /__hui/sessions/:id/follow-up"],
    journeys: ["chat-composer"],
    web: "required",
    phone: "required",
  },
  {
    id: "CHAT-105",
    title: "Recover cleanly from quota exhaustion, rate limits and gateway disconnects",
    behaviour:
      'When a Durable session hits quota exhaustion, a long rate limit or an upstream AI gateway disconnect, HUI pauses it without polluting the transcript and shows a recovery card above the composer with the reason, countdown/reset time, Details ("Recovery details"), Retry now, Switch model, Auto-resume when a reset time is known, and a 1-click "Continue with <fallback>" button that switches stickily and resumes prompt-free.',
    spec: ["SPEC.md#live-chat-projection", "docs/api.md#post-__huisessionsidrecovery"],
    surfaces: ["route:POST /__hui/sessions/:id/recovery"],
    journeys: ["chat-composer"],
    web: "required",
    phone: "required",
  },
];

export default cases;
