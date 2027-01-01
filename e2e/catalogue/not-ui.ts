/**
 * What the catalogue deliberately leaves out, each with its reason: collected surfaces no screen uses (`NOT_UI`), and
 * Part 2 sections of SPEC.md that define no user outcome of their own (`SPEC_EXEMPT`).
 */

export const NOT_UI: Readonly<Record<string, string>> = {
  "setting:vscode.enabled": "Kept so older settings files load and save unchanged; the VS Code launcher is always available, so nothing reads or shows it (SPEC.md#vs-code).",
  "route:GET /__hui/api-schema": "Serves the gateway's JSON Schema to tools and clients; no screen reads it.",
  "route:GET /__hui/bots/:id": "The browser reads bots from the list and its stream; only the CLI and agents read one bot.",
  "route:GET /__hui/bots/:id/memory": "Read by `hui bot memory`; the panel no longer has a Memory tab.",
  "route:GET /__hui/bots/:id/memory/html": "Read by `hui bot memory`; the panel's Open memory page link was removed.",
  "route:GET /__hui/bots/:id/memory/zoom": "Read by `hui bot memory`; the panel no longer has a Memory tab.",
  "route:GET /__hui/bots/:id/soul": "Only `hui bot soul` reads SOUL.md; the panel no longer shows it.",
  "route:GET /__hui/bots/:id/files/:file": "Read by `hui bot soul`, `hui bot user`, `hui bot memory` and `hui bot bootstrap`; USER.md and MEMORY.md have no panel read or write path, and the panel shows neither.",
  "route:PUT /__hui/bots/:id/files/bootstrap": "Only `hui bot bootstrap --file` replaces the operator's BOOTSTRAP.md; the panel never edits it.",
  "route:PUT /__hui/bots/:id/soul": "Only `hui bot soul` replaces SOUL.md; the panel no longer edits it.",
  "route:POST /__hui/bots/:id/messages": "For the CLI and other callers; a bot's composer sends through the session prompt route.",
  "route:POST /__hui/coordination/sessions/:id/supervisor": "HUI's supervisor drives itself inside the gateway; this route is the operator's hand on one session for the CLI and for tools, and no screen draws it yet.",
  "tool:factory_advance": "The Software Factory's runtime core: a lane leader's conversation records an advance verdict through the gateway's Factory tool handler, proven by the Factory engine and tool tests; the Control Room and Lane Detail screens draw the ledger those tools write, and no screen calls a tool directly.",
  "tool:factory_loop_back": "The Software Factory's runtime core: a lane leader's conversation records a loop-back verdict through the gateway's Factory tool handler, proven by the Factory engine and tool tests; the Control Room and Lane Detail screens draw the ledger those tools write, and no screen calls a tool directly.",
  "tool:factory_record_artifact": "The Software Factory's runtime core: a lane leader's conversation records an artifact against an attempt through the gateway's Factory tool handler, proven by the Factory engine and tool tests; the Lane Detail screen's artifact list lands in a later PR, and no screen calls a tool directly.",
  "tool:factory_node_done": "The Software Factory's runtime core: an engaged node worker reports attempt completion after on-disk evidence validation and wakes the Lane Leader on settle, proven by the Factory settle-guard and tool tests; no screen calls a tool directly.",
  "tool:factory_escalate": "The Software Factory's runtime core: a lane leader or a node subagent escalates a tier-2 Arena or a tier-3 card through the gateway's Factory tool handler, proven by the Factory engine and tool tests; the Arena gives each candidate the model its stage's `routes`, `route` or `model:` configures (cycling `routes` one per candidate, no distinctness or family rule) and records each candidate's route and model in the comparison and split proof, retries a failed candidate in a fresh checkout at most twice (never a timeout, re-reading the lane before each retry) and lets a sole finished candidate win with the failures named in its reason, while the Decision Inbox draws the card that lands, and no screen calls a tool directly.",
  "tool:factory_dispatch": "The Software Factory's runtime core: a conversation's model writes a pending draft through the gateway's Factory tool handler, proven by the Factory tool and route tests; the Send to Factory dialog confirms a draft a session writes with the tool, and no screen calls a tool directly.",
  "route:POST /__hui/bots/:id/stop": "For the CLI; Stop in a bot's chat uses the session's stop route.",
  "route:GET /__hui/github/contributions": "Remains for gateway extensions, which read it through context.hui.github.contributions; no HUI screen reads it.",
  "route:GET /__hui/providers/:provider/quota": "Settings → Models reads quota per account; no screen asks for the provider-wide figure.",
  "route:GET /__hui/sessions/:id/thinking": "The thinking level arrives in the session stream's snapshot and frames; no screen reads it separately.",
  "route:POST /__hui/sessions/:id/live": "A conversation's composer starts one (CALL-033), and its call view and strip are the ones a bot's call draws; nothing calls these routes directly, and no shared test drives a live call's audio, so the routes stay recorded here rather than claimed by a screen.",
  "route:POST /__hui/sessions/:id/live/:callId/lines": "Called by that live call's platform, never by a screen (CALL-033).",
  "route:POST /__hui/sessions/:id/live/:callId/delegations": "Called by that live call's platform, never by a screen (CALL-033).",
  "route:POST /__hui/sessions/:id/live/:callId/tasks/:task": "Called by that live call's platform, never by a screen (CALL-033).",
  "route:POST /__hui/sessions/:id/live/:callId/heartbeat": "Called by that live call's platform, never by a screen (CALL-033).",
  "route:DELETE /__hui/sessions/:id/live/:callId": "Called by that live call's platform, never by a screen (CALL-033).",
  "route:GET /__hui/sessions/:id/events": "The browser streams a session over the WebSocket that POST /connect opens; this server-sent events route is for other clients.",
  "route:GET /__hui/sessions/:owner/terminals/:id": "The terminal view replays over its WebSocket and the agent's terminal tool calls the terminal manager directly; no screen calls this route.",
  "route:HEAD /__hui/media/:id/:name": "For probes and tools; the media players fetch with GET and byte ranges.",
  "route:POST /__hui/app/open": "Called by the page itself for a `?open=app` link, to bring the macOS desktop app forward; no screen shows or sets it, and the banner it falls back to is the only visible part (docs/guide.md#desktop-app-and-spotlight-macos).",
  "route:HEAD /__hui/widget-sandbox": "For probes and tools; the widget frame loads the page with GET.",
};

export const SPEC_EXEMPT: Readonly<Record<string, string>> = {
  "why-this-is-now-possible": "Background for Part 2; it describes no behaviour of its own.",
  "ownership": "Who owns which state; the behaviour it implies is cited by the sections it governs.",
  "decisions": "The decision log; use cases cite individual decisions instead.",
  "explicitly-out-of-scope": "Lists what HUI does not do.",
  "desktop-distribution": "Installing and launching the Electron app; npm run test:package covers it.",
};
