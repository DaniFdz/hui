/** The SHELL use cases: Home, routes and deep links, history, drawers, the boot screen and slow loading, the command palette, the sidebar's collapse and search, notices and toasts, copying without the Clipboard API, HUI's own update, and reading a saved conversation offline. */
import type { UseCase } from "./types.ts";

const BEHAVIOUR = "SPEC.md#behaviour";
const LAYOUT = "SPEC.md#what-the-layout-is";
const GATEWAY = "SPEC.md#installed-gateway";
const OFFLINE = "SPEC.md#offline-reading-and-connection-recovery";
const UPDATES = "docs/api.md#browser-updates";
const KEYBOARD = "SPEC.md#keyboard-only-affordances-stay-on-the-web-2026-10-21";
const ESCAPE_ONLY =
  "Escape is a key press with no touch equivalent; the visible control that does the same is its own use case.";

const cases: UseCase[] = [
  {
    id: "SHELL-001",
    title: "Open Home",
    behaviour: "Loading `/` shows the app shell and, in the main area, the new-session form with no session selected. The left icon rail lists New session, Agents, Bots, Dashboard (while Labs enables it), Contributions, Kanban, Sessions and Usage, with Settings pinned at the bottom; the links carry only icons with accessible names and tooltips, and there are no Agents or Bots tabs. Agents marks the current destination and the auxiliary sidebar shows **Collapse sidebar** beside the Agents title, an always-visible **Search sessions** field and the session groups.",
    spec: [BEHAVIOUR, LAYOUT],
    surfaces: ["nav:home"],
    journeys: ["shell-navigation", "sidebar-toolbar"],
    web: "required",
    ios: { excluded: "The rail, auxiliary sidebar and shared drawer are the web app's layout; the iPhone app keeps its own native navigation, Settings screen and panels.", decision: "SPEC.md#the-three-sidebar-shell-is-the-web-layout-2026-12-14" },
  },
  {
    id: "SHELL-002",
    title: "Go to a destination from the rail",
    behaviour: "Selecting Contributions, Kanban, Sessions or Usage on the rail opens `/contributions`, `/kanban`, `/sessions` or `/usage` with that page's heading and full-width content without an auxiliary sidebar, and the selected rail item has `aria-current=\"page\"`. Settings opens the Settings page last shown (Appearance at first) with the rail still visible and the Settings pages in the auxiliary sidebar. Reloading keeps each route.",
    spec: [BEHAVIOUR, LAYOUT],
    surfaces: ["nav:page", "nav:kanban", "nav:settings"],
    journeys: ["shell-navigation", "visual-parity-2026-09-24"],
    web: "required",
    ios: { excluded: "The rail, auxiliary sidebar and shared drawer are the web app's layout; the iPhone app keeps its own native navigation, Settings screen and panels.", decision: "SPEC.md#the-three-sidebar-shell-is-the-web-layout-2026-12-14" },
  },
  {
    id: "SHELL-003",
    title: "Open a page that has no sidebar entry by its address",
    behaviour:
      "Loading the address of a page outside the rail, such as `/activity`, `/logs`, `/about`, `/cron`, `/usage` or `/skills`, shows that page with its heading, and a reload stays there. Old addresses are rewritten: `/worktrees` becomes `/settings/worktrees` and `/settings/sessions` becomes `/sessions`.",
    spec: [BEHAVIOUR, LAYOUT, "docs/api.md#gateway-lifecycle-boundary"],
    surfaces: ["nav:page", "nav:settings"],
    journeys: [
      "shell-navigation",
      "visual-parity-2026-09-24",
      "webawesome-controls",
    ],
    web: "required",
    ios: { excluded: "The rail, auxiliary sidebar and shared drawer are the web app's layout; the iPhone app keeps its own native navigation, Settings screen and panels.", decision: "SPEC.md#the-three-sidebar-shell-is-the-web-layout-2026-12-14" },
  },
  {
    id: "SHELL-004",
    title: "Land on Home from an unknown address",
    behaviour:
      "Loading an address HUI does not have, such as a dropped OpenClaw route (`/agents`, `/approvals`, `/channels`) or a malformed path, replaces it with `/` and shows Home, with no error page.",
    spec: [BEHAVIOUR, LAYOUT],
    surfaces: ["nav:home"],
    journeys: ["shell-navigation", "visual-parity-2026-09-24"],
    web: "required",
    ios: "backlog",
  },
  {
    id: "SHELL-005",
    title: "Open a session, the Bots destination or a bot's chat from its address",
    behaviour: "Loading `/sessions/<id>` opens that session's conversation, and a reload brings back the same conversation; `/bots` opens the Bots destination with Bots current on the rail, its landing in the main area and the roster in the sidebar; `/bots/<id>` opens that bot's chat with Bots current. An address whose session no longer exists lands on Home once the session list has loaded.",
    spec: [BEHAVIOUR, "docs/api.md#gateway-lifecycle-boundary"],
    surfaces: ["nav:session", "nav:bot", "route:POST /__hui/sessions/:id/open"],
    journeys: ["shell-navigation", "visual-parity-2026-09-24"],
    web: "required",
    ios: { excluded: "The rail, auxiliary sidebar and shared drawer are the web app's layout; the iPhone app keeps its own native navigation, Settings screen and panels.", decision: "SPEC.md#the-three-sidebar-shell-is-the-web-layout-2026-12-14" },
  },
  {
    id: "SHELL-006",
    title: "Go Back and Forward through visited screens",
    behaviour:
      "After visiting several pages, sessions or Settings pages, Back and Forward return both the address and the screen shown (heading, selected navigation item, conversation) to each earlier step.",
    spec: [BEHAVIOUR],
    surfaces: ["nav:home", "nav:page", "nav:settings", "nav:session"],
    journeys: ["shell-navigation", "visual-parity-2026-09-24"],
    web: "required",
    ios: "backlog",
  },
  {
    id: "SHELL-007",
    title: "Leave Settings back to where you came from",
    behaviour:
      "**Exit Settings** returns to the page or session Settings was opened from, such as `/activity`, not to Home or a stale session; when Settings was loaded directly by its address it returns to Home. Back after leaving does not reopen Settings.",
    spec: [BEHAVIOUR],
    surfaces: ["nav:settings"],
    journeys: [
      "shell-navigation",
      "sidebar-toolbar",
      "visual-parity-2026-09-24",
    ],
    web: "required",
    ios: "backlog",
  },
  {
    id: "SHELL-011",
    title: "Use the navigation drawer on a narrow screen",
    behaviour: "On a phone-sized or short landscape screen the navigation drawer is hidden behind **Open navigation**. Opening it shows the icon rail beside the active auxiliary sidebar (sessions, bots or Settings pages), and the button reads **Close navigation**; the content and any update notice behind it cannot be reached. Choosing a rail destination or a list row closes the drawer and opens that screen; tapping outside the drawer closes it and returns focus to **Open navigation**. Nothing overflows horizontally.",
    spec: [BEHAVIOUR, LAYOUT],
    surfaces: ["nav:page"],
    journeys: [
      "shell-navigation",
      "update-notice",
      "openclaw-primary-ui-parity",
      "visual-parity-2026-09-24",
    ],
    web: "required",
    ios: { excluded: "The rail, auxiliary sidebar and shared drawer are the web app's layout; the iPhone app keeps its own native navigation, Settings screen and panels.", decision: "SPEC.md#the-three-sidebar-shell-is-the-web-layout-2026-12-14" },
  },
  {
    id: "SHELL-012",
    title: "Open Settings navigation on a narrow screen",
    behaviour: "On a narrow screen Settings uses the same navigation drawer: **Open navigation** opens the icon rail beside the Settings page list and makes the page behind unreachable; choosing a page closes the drawer, opens that page and moves focus to its heading, and tapping outside closes it, returning focus to the trigger without leaving the current page.",
    spec: [BEHAVIOUR],
    surfaces: ["nav:settings"],
    journeys: [
      "shell-navigation",
      "openclaw-primary-ui-parity",
      "visual-parity-2026-09-24",
      "sidebar-toolbar",
    ],
    web: "required",
    ios: { excluded: "The rail, auxiliary sidebar and shared drawer are the web app's layout; the iPhone app keeps its own native navigation, Settings screen and panels.", decision: "SPEC.md#the-three-sidebar-shell-is-the-web-layout-2026-12-14" },
  },
  {
    id: "SHELL-013",
    title: "Close a drawer with Escape",
    behaviour:
      "Escape in the open navigation drawer first closes a session or group menu inside it, returning focus to that menu's button, and then closes the drawer, releasing the content and returning focus to **Open navigation** on the same route. Escape in the Settings drawer closes it without leaving Settings.",
    spec: [BEHAVIOUR, KEYBOARD],
    surfaces: [],
    journeys: [
      "shell-navigation",
      "webawesome-controls",
      "update-notice",
      "sidebar-toolbar",
      "openclaw-primary-ui-parity",
    ],
    web: "required",
    ios: { excluded: ESCAPE_ONLY, decision: KEYBOARD },
  },
  {
    id: "SHELL-014",
    title: "Widen the window while a drawer is open",
    behaviour:
      "With the navigation or Settings drawer open on a narrow screen, widening the window to desktop size closes the drawer and the now-visible desktop layout is fully usable, with nothing left unreachable.",
    spec: [BEHAVIOUR],
    surfaces: [],
    journeys: ["shell-navigation", "visual-parity-2026-09-24"],
    web: "required",
    ios: {
      excluded: "Resizing a browser window; the iPhone app is always narrow.",
      decision:
        "SPEC.md#browser-and-wide-layout-mechanics-stay-on-the-web-2026-10-21",
    },
  },
  {
    id: "SHELL-015",
    title: "Collapse and expand the sidebar",
    behaviour: "**Collapse sidebar** hides the auxiliary sidebar while the icon rail stays, and **Expand sidebar** appears in the collapse control's spot with focus on it, so a second press undoes the first; expanding brings the sidebar back. The expand control sits below an update notice and does not cover the session's title in the chat header. Narrow screens use the drawer instead and do not show the control.",
    spec: [BEHAVIOUR, LAYOUT],
    surfaces: [],
    journeys: [
      "sidebar-toolbar",
      "shell-navigation",
      "openclaw-primary-ui-parity",
      "update-notice",
    ],
    web: "required",
    ios: {
      excluded:
        "The collapse toggle exists only in the wide layout; the iPhone app is always narrow.",
      decision:
        "SPEC.md#browser-and-wide-layout-mechanics-stay-on-the-web-2026-10-21",
    },
  },
  {
    id: "SHELL-018",
    title: "Open the command palette with the keyboard",
    behaviour:
      "⌘K on Apple platforms or Ctrl+K elsewhere opens the *Search or jump to…* palette listing New Session, Sessions, Automations, Plugins and Settings; the arrow keys move through the results and Enter opens the highlighted one. The same chord or Escape closes it and returns focus to where it was.",
    spec: [BEHAVIOUR],
    surfaces: [],
    journeys: ["visual-parity-2026-09-24", "shell-navigation"],
    web: "required",
    ios: {
      excluded: "A keyboard chord, which an iPhone cannot press.",
      decision: KEYBOARD,
    },
  },
  {
    id: "SHELL-019",
    title: "Search for a session, page or Settings page and jump to it",
    behaviour:
      "Typing a search lists matching sessions under Chats, pages under Navigation and Settings pages under Settings, best matches first, or *No results*. Choosing one opens it. On the web the search is the *Search or jump to…* command palette, which closes when a result is chosen.",
    spec: [BEHAVIOUR],
    surfaces: ["nav:page", "nav:settings", "nav:session"],
    journeys: ["visual-parity-2026-09-24", "webawesome-controls"],
    web: "required",
    ios: "backlog",
  },
  {
    id: "SHELL-020",
    title: "See HUI loading over a slow connection",
    behaviour:
      "From the first paint a boot screen shows HUI's name and a loading bar on HUI's light or dark background for the system preference, never a blank white page, until the app has drawn. When loading takes more than six seconds it adds *Still loading — the connection is slow.* with **Reload**.",
    spec: [BEHAVIOUR, "docs/api.md#gateway-lifecycle-boundary"],
    surfaces: [],
    journeys: ["remote-loading"],
    web: "required",
    ios: {
      excluded:
        "The boot screen shows while the page's code downloads; the iOS app ships its code.",
      decision:
        "SPEC.md#browser-and-wide-layout-mechanics-stay-on-the-web-2026-10-21",
    },
  },
  {
    id: "SHELL-021",
    title: "See the boot screen in the chosen theme",
    behaviour:
      "After a theme and accent have been chosen and the app has loaded once, the next load on that device paints the boot screen in that theme's background, text and accent instead of HUI's default colours.",
    spec: [BEHAVIOUR],
    surfaces: [],
    journeys: ["remote-loading"],
    web: "required",
    ios: {
      excluded:
        "The boot screen shows while the page's code downloads; the iOS app ships its code.",
      decision:
        "SPEC.md#browser-and-wide-layout-mechanics-stay-on-the-web-2026-10-21",
    },
  },
  {
    id: "SHELL-022",
    title: "Reload when HUI's code fails to download",
    behaviour:
      "When the app's code cannot be downloaded, the boot screen replaces its loading bar with *HUI could not load over this connection.* (or *HUI could not start.* for any other failure) and a **Reload** button that loads the page again.",
    spec: [BEHAVIOUR],
    surfaces: [],
    journeys: ["remote-loading"],
    web: "required",
    ios: {
      excluded:
        "The boot screen shows while the page's code downloads; the iOS app ships its code.",
      decision:
        "SPEC.md#browser-and-wide-layout-mechanics-stay-on-the-web-2026-10-21",
    },
  },
  {
    id: "SHELL-023",
    title: "Open a long conversation over a slow connection",
    behaviour:
      "Selecting a long session over a slow link shows *Loading the conversation…* with a progress bar in the transcript area, then the whole conversation arrives intact. It never shows an empty *Start a conversation* or an aborted-request toast meanwhile.",
    spec: [BEHAVIOUR, "docs/api.md#post-__huisessionsidopen"],
    surfaces: ["route:POST /__hui/sessions/:id/open"],
    journeys: ["remote-loading"],
    web: "required",
    ios: "backlog",
  },
  {
    id: "SHELL-024",
    title: "Retry a conversation that failed to load",
    behaviour:
      "When the gateway cannot be reached while a session opens, the transcript area shows *Could not load this conversation* with the reason and **Try again**, never an empty chat. Once the gateway is back, **Try again** loads the conversation.",
    spec: [BEHAVIOUR, "docs/api.md#post-__huisessionsidopen"],
    surfaces: ["route:POST /__hui/sessions/:id/open"],
    journeys: ["remote-loading"],
    web: "required",
    ios: "required",
  },
  {
    id: "SHELL-025",
    title: "Find browser-side failures in Logs",
    behaviour:
      "A request the browser could not get to the gateway, or an uncaught error in the page, appears in Logs as a `ui` entry such as *UI request could not reach the gateway*, with repeats merged into one entry with a count. Failures from while the gateway was unreachable appear once it is back, unless the page was reloaded meanwhile.",
    spec: ["docs/api.md#post-__huidiagnosticsui-errors"],
    surfaces: ["route:POST /__hui/diagnostics/ui-errors"],
    web: "backlog",
    ios: "backlog",
  },
  {
    id: "SHELL-026",
    title: "Read and dismiss a chat notification",
    behaviour:
      "Chat notices, such as *Session context cleared.* after `/clear`, appear as a toast in the top trailing corner, never as a paragraph in the transcript: info toasts have no icon, warnings and errors show a triangle, and only errors are announced as alerts. **Dismiss notification** removes the toast; on a phone it fits the screen width.",
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: [],
    journeys: ["chat-notifications"],
    web: "required",
    ios: "backlog",
  },
  {
    id: "SHELL-027",
    title: "See a retry warning until the run settles",
    behaviour:
      "While a run retries after a provider error, a warning toast reads *Retrying after a provider error (attempt 1): …*; a fallback to another model reads *Primary model failed before producing output. Retrying with <model>.* in the same way. When the run ends in an error card, the warning toast closes.",
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: [],
    journeys: ["chat-notifications"],
    web: "required",
    ios: "backlog",
  },
  {
    id: "SHELL-028",
    title: "See the outcome of a sidebar or list action",
    behaviour:
      "The outcome of an action such as copying a session link, moving a session or a bulk delete shows in one toast: a success clears itself after 6 seconds, while a failure, announced as an alert with a triangle, and an in-progress message ending in *…* stay until replaced or dismissed with **Dismiss notification**.",
    spec: ["SPEC.md#live-chat-projection"],
    surfaces: [],
    web: "required",
    ios: "backlog",
  },
  {
    id: "SHELL-029",
    title: "Copy text where the Clipboard API is unavailable",
    behaviour:
      "On a plain HTTP or LAN address without the Clipboard API, **Copy response** still copies the exact assistant text and the button reads **Copied**; the same holds for every HUI copy action. No hidden helper is left in the page and the previous focus and selection return.",
    spec: [BEHAVIOUR],
    surfaces: [],
    journeys: ["clipboard-fallback"],
    web: "required",
    ios: { excluded: "A fallback for pages without the Clipboard API; the iOS app uses the system clipboard.", decision: "SPEC.md#browser-and-wide-layout-mechanics-stay-on-the-web-2026-10-21" },
  },
  {
    id: "SHELL-031",
    title: "Learn that a new HUI release is available",
    behaviour:
      "On an installed HUI, opening the app while online (and every hour after, while it stays visible) shows the non-modal banner *HUI <version> is available* with **Review update** above every screen, Settings included. Checking never installs, restarts or calls a model, and a failed background check shows nothing; the development server shows no banner.",
    spec: [GATEWAY, UPDATES, "docs/api.md#get-__huiupdatecheck"],
    surfaces: ["route:GET /__hui/update/check"],
    journeys: ["update-notice"],
    web: "backlog",
    ios: "backlog",
  },
  {
    id: "SHELL-032",
    title: "Dismiss the update banner",
    behaviour:
      "**Dismiss update notification** hides the banner without touching the composer's draft; it stays hidden for that version until the page reloads, and a different newer version can still appear.",
    spec: [GATEWAY, UPDATES],
    surfaces: [],
    journeys: ["update-notice"],
    web: "required",
    ios: "backlog",
  },
  {
    id: "SHELL-033",
    title: "Review an update from the banner",
    behaviour:
      "**Review update** opens, or creates in OTHER, the *HUI update* session with `/update` in its composer and opens the *Update HUI* dialog with *Installed version <current>*, the latest stable version and **Update to <version>**; nothing installs and no model turn starts. An unsent draft in the previous composer is kept, and **Close** returns focus to **Review update**.",
    spec: [
      GATEWAY,
      UPDATES,
      "docs/api.md#get-__huiupdate",
      "docs/api.md#post-__huiupdatecheck",
    ],
    surfaces: [
      "route:GET /__hui/update",
      "route:POST /__hui/update/check",
      "route:POST /__hui/sessions",
    ],
    journeys: ["update-notice"],
    web: "required",
    ios: "backlog",
  },
  {
    id: "SHELL-034",
    title: "Close the update dialog with Escape",
    behaviour:
      "Escape closes the *Update HUI* dialog, leaving the composer's draft unchanged and returning focus to the control that opened it.",
    spec: [UPDATES, KEYBOARD],
    surfaces: [],
    journeys: ["update-notice"],
    web: "required",
    ios: { excluded: ESCAPE_ONLY, decision: KEYBOARD },
  },
  {
    id: "SHELL-035",
    title: "Check for HUI updates with /update",
    behaviour:
      "Typing `/upd` in any composer, New Session included, offers `/update` (*Check for HUI updates and install the latest release*) without waiting for a session's commands. Sending `/update` opens, or creates in OTHER, the *HUI update* session with `/update` kept in its composer and opens the *Update HUI* dialog; no prompt reaches the model.",
    spec: [GATEWAY, UPDATES],
    surfaces: [
      "command:update",
      "route:GET /__hui/update",
      "route:POST /__hui/update/check",
      "route:POST /__hui/sessions",
    ],
    journeys: ["update"],
    web: "required",
    ios: "backlog",
  },
  {
    id: "SHELL-036",
    title: "Check for an update without installing",
    behaviour:
      "`/update --check` opens the same dialog with what the check found and *Check only. Run /update to install an available release.*, with no install button.",
    spec: [GATEWAY, UPDATES],
    surfaces: ["command:update", "route:POST /__hui/update/check"],
    journeys: ["update"],
    web: "required",
    ios: "backlog",
  },
  {
    id: "SHELL-037",
    title: "Get told how to use /update",
    behaviour:
      "Sending `/update` with any other argument, or with an attachment, sends nothing to the model and shows the error toast *Use /update or /update --check, without attachments. This command is handled by HUI, not the model.*",
    spec: [UPDATES],
    surfaces: ["command:update"],
    journeys: ["update"],
    web: "required",
    ios: "backlog",
  },
  {
    id: "SHELL-038",
    title: "See why an update cannot be installed",
    behaviour:
      "When no stable release is published, the release cannot be read, or HUI is the development server or an externally managed install, the dialog says so, shows no install button and removes the banner; it never claims HUI is current. **Check again** brings the install button back once a release is available.",
    spec: [GATEWAY, UPDATES, "docs/api.md#post-__huiupdatecheck"],
    surfaces: ["route:POST /__hui/update/check"],
    journeys: ["update", "update-notice"],
    web: "backlog",
    ios: "backlog",
  },
  {
    id: "SHELL-039",
    title: "Get stopped from updating while sessions are busy",
    behaviour:
      "**Update to <version>** while a turn on PI's worker is running shows *Finish active sessions before updating HUI.*; the gateway and the turn keep running. After the turn is stopped or finishes, the dialog can install. A Pi Durable run does not block the update and carries on after it.",
    spec: [GATEWAY, "docs/api.md#post-__huiupdate"],
    surfaces: ["route:POST /__hui/update"],
    journeys: ["update"],
    web: "backlog",
    ios: "backlog",
  },
  {
    id: "SHELL-040",
    title: "Install a HUI update",
    behaviour:
      "**Update to <version>** reads **Updating…**, the banner disappears and the dialog shows *Reconnecting to the gateway…* while the gateway restarts, then *Installed version <version>*, *HUI <version> is ready.* and **Reload HUI**, which appears only after a confirmed success. A failed update says why and keeps the previous version running.",
    spec: [GATEWAY, UPDATES, "docs/api.md#post-__huiupdate"],
    surfaces: ["route:POST /__hui/update", "route:GET /__hui/update"],
    journeys: ["update", "update-notice"],
    web: "backlog",
    ios: "backlog",
  },
  {
    id: "SHELL-041",
    title: "Return to an update in progress",
    behaviour:
      "Closing the dialog while an update runs does not cancel it; sending the kept `/update` again reopens the dialog on the running update's status. If the update never reports completion, the dialog says *The update has not reported completion. Check hui gateway status and logs, then reopen /update.*",
    spec: [UPDATES, "docs/api.md#get-__huiupdate"],
    surfaces: ["command:update", "route:GET /__hui/update"],
    journeys: ["update"],
    web: "backlog",
    ios: "backlog",
  },
  {
    id: "SHELL-042",
    title: "Reload HUI after an update",
    behaviour:
      "**Reload HUI** comes back on the same session address with its transcript, tool results and unsent draft, and no update banner. `/update --check` then reports the installed version as current with no install button, and no model request was made by checking, installing or reloading.",
    spec: [GATEWAY, UPDATES],
    surfaces: ["route:POST /__hui/update/check"],
    journeys: ["update", "update-notice"],
    web: "backlog",
    ios: "backlog",
  },
  {
    id: "SHELL-043",
    title: "Save each download where you choose",
    behaviour:
      "In HUI's desktop app a download (a presented file, an attachment card's open link or a Files view's Download) opens a save dialog that starts in Downloads with the file's name, and cancelling the dialog saves nothing.",
    spec: ["SPEC.md#desktop-downloads-ask-where-to-save-them"],
    surfaces: [],
    web: {
      excluded:
        "The browser saves downloads itself, and the save dialog belongs to HUI's Electron desktop app, which the web runner cannot drive; desktop/main.test.mjs covers the chosen path, the cancel and one dialog per download.",
      decision: "SPEC.md#desktop-downloads-ask-where-to-save-them",
    },
    ios: {
      excluded:
        "The save dialog is a macOS desktop app behaviour; the iPhone app has no file save dialog.",
      decision: "SPEC.md#desktop-downloads-ask-where-to-save-them",
    },
  },
  {
    id: "SHELL-044",
    title: "Open a saved conversation without the gateway",
    behaviour:
      "Once a production build's offline files are ready, reloading a previously opened conversation with the gateway unreachable shows that conversation again: its saved message text, the sidebar row for it, and a note reading Saved conversation · <time>. Message text is saved on this device. The composer keeps its draft, the band under it reads Saved conversation · draft preserved. Send waits for a live connection. and Send message stays disabled.",
    spec: [OFFLINE],
    surfaces: [],
    web: "required",
    ios: "backlog",
  },
  {
    id: "SHELL-045",
    title: "Return to a live conversation without resending the draft",
    behaviour:
      "When the gateway is reachable again, the saved conversation becomes live: the saved note and the saved band go away, the header shows the session's own status, the draft is still in the composer with Send message enabled, and the message sent before going offline appears once. Sending the draft then posts it once, as a new turn.",
    spec: [OFFLINE],
    surfaces: [],
    web: "required",
    ios: "backlog",
  },
  {
    id: "SHELL-046",
    title: "Forget the saved conversations",
    behaviour:
      "Forget saved conversations on a conversation saved on this device removes the saved copies from the browser, leaves the draft in the composer with Send message still disabled while the gateway is unreachable, and a reload with the gateway still unreachable no longer brings the conversation or its message text back.",
    spec: [OFFLINE],
    surfaces: [],
    web: "required",
    ios: "backlog",
  },
  {
    id: "SHELL-047",
    title: "Use a phone's chat without a second header row",
    behaviour:
      "At 390 × 844 the conversation's header holds the Active panel chooser in place of its title, so the chat spends one row on that header; the chooser still lists the chat panes, the open Work views and the launchers. The Task progress card starts folded to its current step and count, and opening it shows its steps.",
    spec: ["SPEC.md#behaviour"],
    surfaces: [],
    web: "required",
    ios: {
      excluded:
        "The iPhone app draws its own chat header and does not use the web's narrow layout or its header chooser.",
      decision:
        "SPEC.md#browser-and-wide-layout-mechanics-stay-on-the-web-2026-10-21",
    },
  },
  {
    id: "SHELL-048",
    title: "Widen or narrow the sidebar",
    behaviour: "Dragging the boundary at the sidebar's right edge widens or narrows it, and it stops at 200px and at 460px. The boundary is a separator named **Resize sidebar** that also takes the arrow keys, 16px a press and 48px with Shift, and the sidebar comes back at the width it was left at after a reload.",
    spec: [BEHAVIOUR, LAYOUT],
    surfaces: [],
    journeys: ["sidebar-toolbar", "shell-navigation"],
    web: "required",
    ios: { excluded: "The iPhone app is always narrow, so its sidebar is the drawer, which has no boundary.", decision: "SPEC.md#browser-and-wide-layout-mechanics-stay-on-the-web-2026-10-21" },
  },
  {
    id: "SHELL-049",
    title: "Use the shared chrome of the right-hand panels",
    behaviour:
      "The Work pane beside a chat and the bot panel beside a bot's chat share one chrome: the same 48px header and title style, the same icon controls for Expand/Maximize and Close/Hide, the same left-edge resizer and surface. Their content stays their own: Work tabs and views in a conversation, the bot overview and its pages beside a bot.",
    spec: [LAYOUT, "SPEC.md#the-bot-panel-is-a-profile-you-can-resize-and-expand-2026-10-16"],
    surfaces: [],
    journeys: ["work-pane", "bots"],
    web: "required",
    ios: { excluded: "The rail, auxiliary sidebar and shared drawer are the web app's layout; the iPhone app keeps its own native navigation, Settings screen and panels.", decision: "SPEC.md#the-three-sidebar-shell-is-the-web-layout-2026-12-14" },
  },
];

export default cases;
