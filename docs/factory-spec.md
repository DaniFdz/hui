# Software Factory (Preview)

An authoritative product and architecture contract for **Software Factory (Preview)**: an autonomous
`SPEC -> PR` execution workspace in HUI. This document states what Factory is, how its engine, pipeline
format, escalation, inbox, routing and UI behave, and where each piece of code lives. It is a contract, not
a plan: the modules it names are implemented against it, and a change to the behaviour it describes is a
change to this file.

Factory is marked **Preview** in the product. A path, type or constant marked *(new; PR n)* does not exist on
`main` yet: it lands in that PR. The PR that lands one removes its marker and updates the delivery table at
the end of this document in the same change, so the table never drifts from the code. The markers cover
`SessionGroupFactoryDefaults`, `FACTORY_STATE_VERSION`, `FACTORY_DIR` and its `HUI_FACTORY_DIR` override, the
`factory` page id and every path written beside them; every other path and symbol named here exists on `main`
today, except the names this document introduces — the five Factory tools,
`createFactoryRoutes`, `keepBranch`, `labs.factory`, `leaderSessionId`, `repoSlug`, `NodeStateManifest` and
the pipeline YAML keys — which land with the module that owns them.

## Product boundaries

HUI offers three ways to put an agent to work. They sit side by side, each with its own shape of work.

| Surface | What it is | When the operator reaches for it |
|---|---|---|
| **Sessions** | A lightweight interactive chat: one conversation, one checkout, worktrees, rewind, `/compact`, autonomous mode | Thinking through a change with an agent, in the open |
| **Bots** | Named, persistent agents with routines, triggers, calls and their own OptChat memory | Assisting with the work the operator returns to every day |
| **Software Factory (Preview)** | An autonomous `SPEC -> PR` execution workspace: lanes that run a YAML pipeline of stages to a pull request and shepherd it | Handing a written specification to a pipeline and watching stages advance on evidence |

- **Factory removes nothing.** Staff, the Captain, the Dashboard, the Shared status board
  (`server/coordination/`, `src/views/dashboard.ts`) and Autonomous mode keep their behaviour and their
  routes. Factory adds a destination, a store, a route namespace and a set of tools; it rewrites none of them.
- **A lane is not a session, a bot or a Dashboard decision.** A lane's stage work runs in subagents Factory
  spawns, and its escalations are Decision Inbox cards. Neither appears in the Dashboard's queue.
- **Preview is a badge, and the opt-in is a Labs key.** The Factory **page header** carries the `Preview` badge;
  the icon rail entry carries no visible badge — only its icon, its tooltip and its accessible name
  "Software Factory, Preview". The single switch is `labs.factory`: the `labs` object is declared in `server/api/settings.ts`
  (`Settings`) and held with its defaults in `server/hui-settings.ts` (`DEFAULT_SETTINGS`, `normalizeLabs`),
  where today it holds exactly `denseObservability` and `detailedDebug`. `labs.factory` is **reserved by this
  document** and added by PR 2. It is off by default. Gating a preview behind a Labs key is the precedent
  SPEC.md set in *Bots stay behind an opt-in Labs setting while they are a preview* (2026-10-07) with
  `settings.labs.bots`, an entry SPEC.md marks superseded by *Bots are always on* (2026-10-20): Factory follows
  that precedent for the gate, not the outcome the later entry records.
- **Off means dormant and lossless.** With `labs.factory` off, `/factory` resolves Home and every
  `/__hui/factory/…` route answers 409 naming the setting. Nothing a lane stored is deleted; turning the key
  on restores every lane, decision and artifact as it was. Turning it on also recovers lanes and arms the
  settle guard's sweep and reconciliation immediately; turning it off disarms its timers without deleting or
  rewriting stored lanes.
- **One Labs key, four files.** A Labs flag lands in `server/hui-settings.ts` (`DEFAULT_SETTINGS` and
  `normalizeLabs`), `server/api/settings.ts` (`Settings` and the published `labs` object), the browser copy
  `src/lib/settings/settings.ts`, and the Labs page (`renderLabs` in `src/views/hui-owned-surfaces.ts`); the
  portable fixtures `server/hui-settings.fixture.json` and `src/lib/settings/settings.fixture.json` keep the
  two normalizers in step.

## Scope and group defaults

### One global workspace

`/factory` is one page over every group and every project. Project groups become **filter pills** across the
Control Room, and a pill narrows what the page draws rather than switching to another page.

The seams already exist:

- **A page id.** `src/lib/pages.ts` holds `PAGE_ROWS`, an array of `[id, label, area, summary]` tuples;
  `HUI_PAGES` is built from it and `HuiPageId` is its first column. A `factory` row types `/factory` into
  `resolveNavigation` (`src/lib/navigation.ts`, `ROUTABLE_PAGES`) and into
  `navigationPath({ kind: "page", page })`, so no new `NavigationTarget` kind is needed.
- **A rail entry.** `PRIMARY_NAV` in `src/views/shell.ts` lists `{ id, label, icon }` entries, and `renderRail`
  draws each one whose `id` it finds in `props.pages`, so an entry whose page is absent draws nothing. Factory
  adds one entry, placed directly under Bots, above the rail's divider, beside Agents and Bots, with Dashboard,
  Connectors and Usage below it; it is drawn only while `labs.factory` is on. The rail entry draws no `Preview`
  badge: the icon is the whole visual, and the item's accessible name is "Software Factory, Preview" because the
  rail's existing shape gives each item `aria-label`, `data-hui-tooltip` and an `.sr-only` label, so the word
  lives in the label while the page header carries the visible badge.
- **A page renderer.** `src/views/pages.ts` maps a dedicated page id to its renderer through `PAGE_RENDERERS`
  and `dedicatedPageRenderer(id)`; `factory` joins that map.
- **A palette row.** `src/views/command-palette.ts` turns every page in `props.pages` into a row through
  `pageItem` and searches the id, area and summary. The palette needs no Factory code; only the default-page
  list (`DEFAULT_PAGE_IDS`) stays as it is.
- **Lane Detail is a view state, not a second path.** `resolveNavigation` recognises exactly four two-segment
  path families — `settings/…`, `sessions/…`, `bots/…` and `ext/…` for an extension page — and sends every other
  two-segment path Home, so a `/factory/lane/<id>` path would never route. A lane opens inside the page and is
  addressable as `/factory?lane=<id>`, the same query-link form the Dashboard reads with `dashboardAskFromSearch`
  (`/dashboard?ask=<id>`).

### Group defaults

A group already carries its own defaults on one record. `SessionGroupConfig` (`server/sessions/sessions.ts`)
holds `label`, `cwd`, `workspaceMode`, `baseRef`, `worker`, `connectors`, `autonomousMode` and `supervisorMode`;
`GroupSessionDefaults` (`server/sessions/group-session-defaults.ts`) is what the group lends a session a Captain
starts. Factory extends that same record with one optional `factory` object:

```ts
type SessionGroupFactoryDefaults = {
  /** Base directory a lane works in or is cut from; absent falls back to the group's `cwd`. */
  cwd?: string;
  /** Pipeline name a run starts on; absent is `default-sdlc`. */
  pipeline?: string;
  /** Worker pool name from `workers.yaml`; absent is the pool named `default`. */
  pool?: string;
  /** Whether a lane gets its own git worktree. Default `true`. */
  worktree?: boolean;
};
```

- **Resolution order.** The run's own request beats the pipeline's `worker_pool`, which beats the group's
  `factory.pool`, which beats the group's binding (`groupBindings[group].workerPool`), which beats the pool named
  `default`. A pipeline name and a checkout follow the same shape: the request's `pipeline` beats the group's
  `factory.pipeline`, which beats the group's binding (`groupBindings[group].pipeline`), which beats `default-sdlc`;
  the request's `cwd` beats the group's `factory.cwd`, which beats the group's `cwd`; `worktree` defaults to `true`
  unless the request or `factory.worktree` says `false` (a pipeline that says `worktree: false` never gets one).
- **A lane never lands in a bot's folder.** A lane request that names no `cwd` takes the group's
  `factory.cwd`, then the group's `cwd`, and a group that names neither refuses the launch with the sentence
  `GROUP_PROJECT_MISSING` already carries, as `createSession` and `sessions_spawn` do — 400 from the factory routes.
- **The group record keeps its owner.** Factory's fields are written through the session-group routes beside
  the existing defaults and stored in `sessions.json` with them; Factory keeps no second copy of a group.

## The hybrid execution engine

Factory splits judgement from state. The gateway owns everything deterministic and every safety decision; a
lane's leader model owns only what needs a model.

| The gateway owns | The lane leader owns |
|---|---|
| Parsing and validating the pipeline YAML, and each attempt's `state.yaml` manifest schema | Reading the spec and choosing which runbook the lane runs |
| Ordered stage transitions, one valid next state at a time | Composing each node's brief |
| Loop-back budgets (`max_retries`) and their refusal | Judging the evidence a node returned: its report, its manifest, its command logs and screenshots |
| The lane, attempt, decision, artifact and follow-up ledger | Whether a node passed, failed, needs a decision or earns an Arena |
| Committing a node's work at the leader's verdict, so `HEAD` is known when a loop-back resumes | Deciding what a node's work is, so the gateway can commit it as that node settles |
| Every file written under `FACTORY_DIR` | Driving `verify` and scoping `review` |
| Recovery of every run across a gateway restart, including removing leftover Arena candidate checkouts tied to a lane | Escalating a tier-3 decision in the operator's words |
| Worktree creation, keeping, cleanup and the Arena's candidate checkouts | Nothing else: no state, no money, no cleanup |
| Reading the lane's pull request back after an answered card (`gh pr view`), and settling a lane GitHub already reports merged | |
| Stall detection, the quiet-budget watchdogs and their one nudge, including a shepherd-stage turn that ended with only its watcher running | |

### What the gateway enforces

- **Validation before a lane exists.** `server/factory/pipelines.ts` refuses the pipeline, naming the file and the
  field, on each of these: an unknown top-level key (`name`, `description`, `worker_pool`, `worktree`, `stages` are
  the only ones); an unknown stage key (the file is snake_case, so `workerPool` or `retries` is an unknown key); an
  empty stage list; two stages with the same `id`; a `name`, `skill`, `route`, `routes` entry or `worker_pool` that
  is not a lowercase slug; an empty `description` or one over 500 characters; a `loop_to` naming a stage that is
  neither earlier in the file nor the stage itself; a `max_retries` that is not an integer 0..10 (default 3 — a
  `loop_to` needs none of its own); a `fanout` that is not an integer 1..16; a `route` or `routes` entry that
  `Settings["models"]["routes"]` does not hold, when the settings are known; a `model` that is not a non-empty
  `provider/id` string of at most 200 characters; a stage that names `model` beside `route` or `routes`; `worktree`,
  `silent` or `arena` that is
  not true or false; an `artifacts` entry that is not a non-empty string of at most 100 characters; more than 64
  `reads` paths, or a path that is not a non-empty string of at most 500 characters. **A stage with no `route` is
  legal**: the pipeline file is accepted and the lane leader lets the node inherit the leader's own model, the way
  `sessions_spawn` does for an omitted route; a stage pinned to a `model:` instead runs on that model. `arena` and
  `fanout` are hints, never gates: no value of either
  refuses a pipeline or an advance. **A stage whose `skill` resolves to nothing refuses the launch before a lane
  exists**: after resolving the pipeline and before any worker is selected, worktree cut, spec written or lane
  recorded, the engine resolves every stage's skill through the node-skill layers; any missing skill throws
  `PipelineValidationError` (400 `pipeline-invalid`) naming the pipeline file (or the built-in/override label),
  `stages[i].skill`, the stage id and skill of every missing stage in one message, and no lane, worktree or leader
  conversation is created. **A stage pinned to a `model:` the model catalog does not hold refuses the launch the
  same way**: at that same point the engine checks each stage's `model:` against the PI model catalog and throws
  `PipelineValidationError` naming the pipeline source, `stages[i].model` and the stage id, before any lane,
  worktree or leader exists; a stage that names no model never reads the catalog, and an empty or unavailable
  catalog blocks nothing, matching `sessions_spawn`'s own model check. A skill that disappears after launch still
  falls back to the missing-skill placeholder
  when a later brief is composed, without failing the committed transition.
- **Ordered transitions.** Only the lane's current stage may complete, and only forward to the next node or
  back along its own `loop_to` arc. Any other transition is refused (`verdict_not_allowed`), so a confused
  leader cannot skip `verify` or jump a review.
- **Manifest schema, not the leader's judgement.** The node writes the attempt's `state.yaml`; the gateway
  parses it and validates it against the `NodeStateManifest` schema, refusing a malformed one with
  `invalid_manifest`. It validates graph legality and that schema only: it does not re-judge the leader's
  evidence, and it never refuses an advance for a missing artifact, because a task may legitimately produce
  none.
- **Loop budgets.** Every taken arc is counted per lane and recorded in the ledger. At `max_retries` the arc
  is refused (`budget_spent`); that refusal raises a Decision Inbox card straight away, with no extra attempt
  and no Arena, and settles the pass it was refused for as a failed attempt, so that pass's time counts toward
  the stage's cumulative `timeMs`. Answering the card's `retry` enters the stage again as its next attempt, in
  a fresh `artifacts/<lane>/<stage>/<attempt>/` directory, leaving the previous pass's `report.md` and
  `state.yaml` where they were written.
- **A commit at every settle.** The gateway owns the lane's checkout, so when the leader records an `advance`
  it commits that node's work as the node settles and `HEAD` becomes a known commit. `implement` leaves its
  edits uncommitted for that commit; a loop-back resumes from the commit the last settle left and fixes
  forward from it.
- **The ledger.** Lanes, node attempts, arc counts, verdicts, decisions, artifact records, promoted
  follow-ups and pending drafts are committed to `FACTORY_DIR/factory.json` before the leader is asked to
  do anything, so a crash never re-runs a node that already committed.
- **Recovery.** On gateway start, a lane whose leader's Durable conversation has no live run is re-entered
  from the ledger: the attempt that committed is not repeated, and the leader is told what it last recorded.
  A lane whose current attempt still has an engaged worker whose conversation exists is left to that worker:
  a worker that already reported has its recorded `done` or `escalate` wake delivered to the leader to be
  judged, a worker whose run is live or still marked to resume gets a wait message naming it, and only a lane
  with no engaged worker left gets the generic recovery prompt — so recovery never sends a leader off to
  delegate that stage to a second worker. An engaged worker whose run ended without a report is left to the
  guard's startup reconciliation, which nudges it and wakes the leader if its next run also ends without
  reporting. A report that cannot reach the leader reports `reentry_failed` and never falls back to that
  prompt. A lane whose leader conversation is missing or gone gets a new one automatically, and only a leader
  that still cannot be created raises the `Lane has no leader` card. A leader whose own interrupted run the
  session layer resumed at boot is left to that run, with no recovery prompt, even once that run has finished
  and cleared the registry's run marker; that boot mark only answers the leader question and never counts as
  evidence that a node worker is still at work. A backend that began stopping before Durable finished
  resuming starts no Factory recovery. Recovery also removes leftover Arena candidate checkouts from a previous
  gateway process: it reads the worktree inventory once per engine lifecycle and removes every `factory-arena/`
  checkout whose branch ties to a lane in the ledger (paused and closed lanes included), leaving untied Arena
  branches and every other worktree alone; an inventory or removal failure never fails recovery and leaves the sweep
  to the next call. The Durable runtime already resumes its own conversations
  (`docs/api.md`, `## Durable runtime binding`); the ledger supplies the lane state the conversation was
  working on.
- **A card open while a worker finishes.** While a lane waits on a card, an engaged node worker can still finish
  (`factory_node_done`) or escalate (`factory_escalate`); the terminal record and its signal are kept and nothing is
  delivered to the leader until the card is answered. Answering the card always carries the operator's words in the
  message the leader receives: when this attempt's worker has already reported, the message delivers its report wake
  (or escalation wake) to be judged with the answer appended; when the worker is still at work, the message tells the
  leader to wait for it with the answer appended; otherwise the stage brief carries the answer. The leader's own
  advance, loop-back or escalation stays refused while its card is open.
- **A card's answer hands the lane the GitHub step.** An option may carry `action: "mark-ready"` or `action: "merge"` — no other value is accepted — and answering it records the operator's approval of that step. The gateway writes nothing to GitHub: the merge procedure is repository policy it cannot know (a merge commit or a rebase instead of a squash, required checks, branch protection, a merge queue such as bors, a release branch), so the approval is delivered as an instruction the lane's agent performs with the repository's own documented procedure — it reads the repository's `AGENTS.md`, `CONTRIBUTING.md` or a repo-provided skill, checks the head commit and the required checks, runs whatever the repository asks for, and reports what GitHub answered. The pull request is the lane's newest `pr` artifact whose href is an https GitHub pull request URL. What is left to the gateway is deterministic: the answer is recorded first, then the lane's pull request is read back once (`gh pr view --json state,isDraft` through `execFile` with an argument array and `HUI_GITHUB_CLI`, else `gh`, never a shell; `server/factory/github-actions.ts` owns that read and nothing else), so the response's `action` (`ok`, `prUrl`, `pullRequest`, `state`, `draft`, `merged`, or `error` when the read failed) and a lane note say what GitHub reports now, and the leader's brief for the decision carries the instruction with that state. The lane resumes as usual; a pull request GitHub **already** reports `MERGED` settles the lane at once through the same guarded merged cleanup the shepherd watcher hook runs — no stage brief is sent, and the answer carries `delivery: { delivered: false, sessionId?, error }` (and a lane note says the same) telling whether the gateway closed the lane and removed its checkout, or that the lane stayed open on the `Merged lane worktree has work to lose` card and why. A pull request merged by the lane's agent closes its lane when the shepherd watcher reports the merge or when a later answer reads it `MERGED`. A read that reports `CLOSED` hands nothing over: the lane note and the leader's brief say there is nothing to merge or mark ready, and the lane stays open. No card asks the operator to click on GitHub: answering the option is the approval, and the lane performs the rest.
- **Stalls.** `server/factory/settle-guard.ts` owns the event-driven settle guard and its safety net, with
  `FACTORY_IDLE_BUDGET_MS` (15 minutes) and `FACTORY_SAFETY_NET_MS` (2 hours), swept every 5 minutes. A
  running node worker whose session has produced no runtime event for the idle budget wakes its Lane Leader
  once, naming the worker, the tool call it is inside and how long it has been quiet; nothing is killed and
  no operator card is raised for a worker, and long work that keeps printing keeps the runtime event clock
  fresh and triggers nothing. A leader waiting on its own worker is not stuck: its quiet clock starts at the
  newest of its own activity, the activity of any session in its tree that is still running, and the guard's
  own last delivery to it (persisted on the lane and on the leader's signals), so a leader inside
  `agents_wait` for a talking worker triggers nothing and a leader the guard has just told about a quiet
  worker is not carded for it. A Lane Leader quiet for the same budget gets one HUI-initiated stop of its own
  live run — never its workers' — followed by one bounded nudge naming the command that was stopped, its last
  tool call and the quiet time, once per stage attempt: when the attempt's worker already reported, the nudge
  points at that report's `report.md` and `state.yaml` paths and asks for a verdict instead of delegating the
  stage again, and otherwise it asks for the attempt to be continued. A second quiet stretch in the same stage
  and attempt raises one deduped **`Lane stalled`** Tier-3 card in the Decision Inbox, naming the leader
  session, the stage, the attempt, the tool and the quiet time, and spends no second stop or nudge. The stop
  is HUI's own: its run end is a cancellation, so it never counts as the leader's settle and never consumes the
  leader's ordinary settle nudge. Answering a `Lane stalled` card with `retry` stops the leader's live run
  through the session port (`stopRun`) before the fresh brief is delivered, so the brief runs on the now-idle
  leader instead of queueing behind the stuck command. A lane with no live non-wedged work at all is caught by
  the 2-hour safety net: one nudge into the leader's conversation, then a **`Lane stalled`** card after another
  window, naming the stage, the attempt and what the gateway last saw.
- **Settles.** A node worker that settles without reporting gets one nudge, and the Lane Leader is woken when
  it settles again with nothing of its own running; a leader that settles twice with no verdict and no active
  work gets one nudge and then the `Lane stalled` card, which names the provider's error message when the run
  that ended last failed — a clean settle of the assignment clears an earlier run's error. A `done` or
  `escalate` terminal already recorded for an assignment settles it once whichever token asks for it, a finish
  reported for a stage or attempt the lane has already left wakes nobody, each report yields one signal to the
  leader, and clearing an attempt drops its undelivered signals while startup reconciliation delivers only what
  belongs to the lane's current stage and attempt. A run HUI cancelled — a worker its leader or parent stopped —
  wakes nobody and marks its assignment spent, so reconciliation neither nudges that worker nor reopens it; a
  worker stopped by its timeout or by the operator's Stop reports that end and is an unexpected exit that wakes
  the leader once, never a nudge to the worker; and a late settle from an assignment the lane already cleared,
  worker or helper, wakes nobody. At the shepherd stage, with no open decision, a leader that ended its turn
  with no verdict while only its shepherd watcher — a running watcher whose purpose starts with `Shepherd PR` —
  is running is treated as idle rather than busy: its first settle delivers `leaderShepherdNudgeText`, and a
  second raises the deduped **`Lane stalled`** card whose detail says only its shepherd watcher is running. An
  active child, worker, helper or any other active watcher (one with another purpose, such as a wait for CI)
  still suppresses that nudge, and every other stage is unchanged.
### The thin lane leader

A lane's leader runs in its own Pi Durable conversation (`server/runtimes/durable*.ts`, `docs/api.md`
`## Durable runtime binding`), created through the session path so it has HUI's tools, survives a restart, and
has a transcript the operator can open. It is a **fresh conversation per lane**, not a shared pool: no lane
reads another lane's context.

- **Its name, and a lane that could not open it.** The conversation's title is the lane's title under a
  `Factory lane: ` prefix, clipped as a whole to `SESSION_TITLE_MAX` so a lane named at `FACTORY_TITLE_LIMIT`
  still opens one; the lane keeps its own title. A conversation that cannot be created leaves the lane
  `waiting_decision` on an escalation card naming the failure, and answering that card with `retry` — or
  resuming a paused lane that returns to `running` with no leader (for example after its card was answered
  while paused) — opens the leader then, from the same stage brief it would have started with, escalating
  again if it still cannot be created. A lane whose recorded leader conversation no longer exists is treated the
  same way when it is entered (resume, an answered card or recovery) and gets a new conversation automatically.
- **It is a background session.** A lane leader (`factoryLane`, no parent and no bot) counts as a background
  session (`isBackgroundSession`, `server/sessions/sessions.ts`): a quota pause or a failing run fails over
  stickily through the configured fallback models instead of waiting on an operator banner, like a subagent or
  a bot's chat.
- **It follows a pstack-style delegation playbook.** The leader plans, delegates and judges; it never
  implements. Each node attempt spawns a fresh subagent on the brief the leader composed, and a retry spawns
  a new one rather than resuming the one that failed, so a failed attempt's context cannot leak into the
  attempt that replaces it. `verify` is the one exception: the lane's worker runs it on the leader's word.
- **It delegates through `sessions_spawn`.** A node names a `route`, which is a route name from
  `Settings["models"]["routes"]`, resolved by `resolveSubagentRoute` (`server/sessions/session-route.ts`) and
  refused when the catalog does not hold the model. The packed routes are `staff/routes.json` — entries of
  `{ name, description }` for `planner`, `explorer`, `worker`, `reviewer` and `verifier`. `readStaffPack`
  (`server/staff/pack.ts`) fills each `StaffRoute`'s `model: ""` (plus an optional `thinking`), so
  `sessions_spawn` inherits the caller's model the way it does for an omitted route
  (`server/agent-tools/subagents.ts`). `mergeRoutes` (`server/staff/service.ts`) merges the pack's routes into
  Settings by name, never replacing a route the operator already has.
- **It follows the staff pack's playbooks.** The packed skills live in the staff pack (`staff/skills/`, read by
  the server through `STAFF_PACK_ROOT` in `server/staff/pack.ts`, which `scripts/build.mjs` copies to
  `build/staff/` so an installed archive carries it the way it carries `build/skills/`), and they are offered
  to a Captain bot's home, not to an ordinary Durable conversation. `server/factory/leader.ts` reads
  `delegate` and `verify` from that pack root into the leader's prompt sections, so the leader
  follows their methods: the pack's `delegate` for a brief with a named scope and evidence, its `verify` for
  proving a claim. They are never added to `bundledSkills` or to a session's skill offer.
- **It composes each node's brief.** The brief carries the node's `SKILL.md` body, the path of the lane's spec,
  the artifact paths the node's YAML `reads` list names, the artifact kinds the stage's YAML `artifacts` list
  declares (expected outputs, never an advance gate), and one line naming the loop-back when the node is entered
  on one. Beside those the engine prepares from the ledger and the disk, and the brief prints, the lane's earlier
  settled attempts whose attempt directories still hold files (`<stage>/<attempt>: <dir> — <files>`, at most six
  attempts and eight files each, the failed attempt a loop-back came from first and marked as the one that sent the
  lane back), the repository's project memory notes (the newest few, clipped, labelled as notes from earlier lanes
  and not instructions) and the open follow-ups the operator assigned to this lane (at most eight), each section
  omitted when it has nothing to say. The attempt also records the route it runs on and the model it ran on
  (`stageRuns[].model`): the model the stage pins with `model:`, else the model its route names, else the model the
  lane's leader conversation runs on, else
  `Settings["models"]["primary"]`. A stage pinned to a `model:` prints `Model: <provider/id>` in place of the brief's
  `Route:` line. A custom node gets the identical brief shape: its `SKILL.md` is its behaviour and the YAML is its
  wiring. Each delivered message wraps that brief in a short leader-directed directive (`composeLeaderBrief`,
  `server/factory/leader.ts`): this conversation is the lane's Lane Leader and not the node, so it spawns a fresh
  subagent with `sessions_spawn` on the node's route, or with `model: "<provider/id>"` for a stage pinned to a model
  (or with `route` omitted, so the subagent inherits the
  leader's own model, when neither the pipeline nor the operator's per-node override names one) and hands it the
  node brief verbatim as its prompt — handing that same brief to the lane's worker conversation instead for
  `verify`, the one stage the worker runs on the leader's word. The leader ends its turn instead of holding it:
  the subagent's completion event arrives in its conversation as the next message and wakes it, and it then reads
  the attempt's `report.md` and `state.yaml` and records its verdict with the factory tools in that turn. The node
  brief inside the wrapper is unchanged, and the engine still returns the raw node brief as `FactoryLaneEntry.brief`.
- **It judges the evidence; the gateway checks the shape.** The leader reads the attempt's `report.md` and
  `state.yaml`, the command logs and screenshots in the lane's artifacts, and the pull request the lane opened,
  and its verdict — `advance`, `loop_back` or `escalate`, with a one-line reason — is recorded in the lane
  ledger. The gateway validates graph legality and the manifest schema and nothing else. "The tests passed" in
  a node's report is not evidence; a recorded check with its command and exit status is.

### The four validated tools

Every lane state change goes through one of four gateway tools. None of them trusts its caller: the handler
checks the calling conversation before it reads anything else.

| Tool | Arguments | What the gateway does with it |
|---|---|---|
| `factory_advance` | `{ lane, stage, reason }` | Records the leader's `advance` verdict. Verifies that the stage is current, that the graph allows an advance from it and that the attempt's `state.yaml` matches the manifest schema; commits the node's work and opens the next node |
| `factory_loop_back` | `{ lane, stage, reason }` | Verifies the `loop_to` arc and the budget, counts the arc, refuses at `max_retries` with `budget_spent`, records the `loop_back` verdict and opens the new attempt from the `HEAD` the last settle left |
| `factory_record_artifact` | `{ lane, stage, kind, label, path \| href \| text }` — `kind` is one of the six YAML artifact kinds (`spec`, `diff`, `log`, `screenshot`, `note`, `pr`), and a `path` must sit inside the lane's checkout (its worktree, or the group's directory when `worktree: false`) | For an artifact the leader itself records, such as an Arena comparison: copies or measures it, records it against the attempt, and refuses a `path` outside the lane's checkout |
| `factory_escalate` | `{ lane, stage, tier, title, question, whatChanged, whyBlocked, recommendation, questions?, options }` — `tier` is `2` or `3`; `whatChanged`, `whyBlocked` and `recommendation` are the required three-part brief; `options` is a non-empty array of `{ id, label, description?, recommended?, preview?, previewHtml?, previewImage?, previewVideo?, previewMermaid?, action? }` with exactly one option carrying `recommended: true`; `questions` is 1–8 stepped questions, kept as small as possible (ideally 1) | Callable by the leader **and** by a node subagent of that attempt. A subagent's call bubbles to the lane's leader, which resolves it or forwards it. The leader's call validates the tier: a tier-2 call runs the Arena (`server/factory/arena.ts`), which commits finished candidate work before comparison; a candidate that fails to run is retried in a fresh checkout from the same base at most twice (never a timeout), re-reading the lane before every retry, before each further candidate's checkout and once before the comparison or a landing, and a lane that leaves the stage stops the Arena, removes its checkouts and lands and records nothing, while after the Arena returns the engine re-reads the lane and refuses `stale_stage` with no card, landing or note; only finished candidates are compared, a sole finished candidate wins with the others' failure reasons and attempt counts, and a clear winner proceeds while a split becomes a tier-3 card; zero finished candidates, a candidate that could not commit its work, a no-change winner or a failed apply fails back to the tier-3 card carrying the original options and reason; a tier-3 call raises a Decision Inbox card |

- **The next brief is delivered, not prompted blind.** Every settled `factory_advance`, `factory_loop_back` and tier-2
  `factory_escalate` winner that opens the next attempt delivers that attempt's brief into the leader conversation and
  reports it as `nextBrief: { delivered, delivery?, error? }`; a decision answered on the card the lane waited on
  reports the same re-entry in `delivery`. `delivery` is `sent` when the conversation ran the brief at once and
  `queued` when it went behind the run already in flight: the leader that records a verdict normally calls the tool
  from inside its own streaming turn, so its next brief is normally `queued` and arrives as the leader's next user
  message once that turn ends. A `queued` brief is only as durable as the inbox that holds it: a Durable leader keeps
  it in its own persisted inbox, while a legacy PI session keeps it in the gateway's memory until the turn ends, so a
  gateway that stops in between loses it (the next `recover()` re-reads the ledger and delivers the stage's brief
  again). The delivered brief is always the leader-directed wrapper around the node brief, never the bare node brief:
  the leader delegates the attempt (ending its turn until the subagent's completion arrives), then judges the
  evidence and records the verdict with the factory tools. A brief nothing could take is recorded as a lane note
  and still settles the verdict it belongs to (`nextBrief.delivered: false` with its `error`), and a lane whose
  recovery prompt is refused reports `reentry_failed` and is tried again by the next `recover()`.

A recorded artifact is drawn, and mirrored, without changing the ledger:

- **A staged screenshot carries a URL.** A `screenshot` artifact recorded from a file inside the lane's checkout with
  no `href` is staged once into HUI's presented-media store (`server/agent-tools/presented-media.ts`) and its
  `/__hui/media/…` URL recorded as the `href`; a staging failure records the path alone and never refuses the tool.
  The ledger artifact carries that `href` beside its `path` in the field the record already has: no persisted format
  changes, only what a screenshot record fills in.
- **The leader conversation shows it too.** Each recorded lane artifact is mirrored — best-effort, and only while
  `labs.factory` is on — into the lane leader conversation's ArtifactStore (`~/.config/hui/artifacts.json`) under id
  `factory-<artifact id>` (`leaderArtifactParams` and `subscribeFactoryArtifactMirror` in
  `server/factory/artifacts.ts`), so **Take over session** shows the plan, diff, screenshot or pull request in the
  conversation's Artifacts view. The mirror **reuses** the screenshot the ledger already staged, by handing that
  `/__hui/media/…` URL to the ArtifactStore, so the presented-media store holds one copy for it and never a second;
  a ledger screenshot with no staged `href` still mirrors by staging its `path`. Only a record made after the lane
  has a `leaderSessionId` has a conversation to mirror into, and the mirror covers each recorded artifact only while
  that conversation's own 30-artifact cap allows: a later mirror is skipped, never a failed or delayed ledger write.
  The `factory-<artifact id>` prefix is reserved for the mirror — the conversation's `artifact` tool refuses to upsert
  or remove a `factory-` id — and a record the store refuses as a duplicate (its URL or file the conversation already
  shows) is skipped the same way and stays unmirrored. `FactoryStore` remains
  the source of truth, and the mirror adds no field to any payload.

- **A caller cannot fake an attempt.** The ledger is the record of what is current: a call naming a stage that
  is not the lane's current one — or an Arena that returns after the lane left its stage — is refused with
  `stale_stage`, and an attempt whose `state.yaml` does not match the schema is refused with `invalid_manifest`.
- **Judgement stays with the leader.** The gateway does not verify the evidence the leader read and never
  refuses an advance for a missing artifact: a node may legitimately produce none, and the leader is
  accountable for the verdict it records.
- **Refusal codes.** The gateway answers a refused call with one of these codes: `unknown_lane`,
  `wrong_caller`, `stale_stage`, `invalid_manifest`, `verdict_not_allowed`, `budget_spent`,
  `artifact_outside_checkout`, `tier_not_allowed`. A refusal changes no state and reaches the model as a failed
  tool result.

Where the tools join the offer:

- **Declarations** live in an extension module gathered by `huiToolDefinitions`
  (`server/runtimes/hui-tools.ts`), which is also what `shippedTools()` (`server/runtimes/tool-catalog.ts`)
  publishes to the Tools page and what the use-case catalogue collects as `tool:` surfaces.
- **Durable conversations** receive them through `huiDurableTools` (`server/runtimes/durable-tools.ts`), which
  wraps each `ToolDefinition` and dispatches the call through the conversation invoker. A Factory tool is
  marked `unsafe` by `replayPolicy` (only the read-only set is `safe`), so an interrupted call is reported to
  the model rather than replayed after a crash.
- **PI worker sessions** reach the same definitions over the loopback bridge (`server/agent-tools/bridge.ts`);
  the gateway's one agent-tool handler in `server/services.ts` dispatches on `invocation.action`.
- **One offer, and the handlers hold the line.** The five Factory tools join HUI's one tool offer through
  `huiToolDefinitions()` (`server/runtimes/hui-tools.ts`) exactly as every other HUI tool does, so
  `shippedTools()` (`server/runtimes/tool-catalog.ts`) lists them for the Tools page and the use-case catalogue
  collects them as `tool:` surfaces, and the gateway's one dispatch boundary for them is
  `server/agent-tools/factory.ts`. The four validated lane tools are offered to a lane leader's conversation alone:
  `applyTools` (`server/runtimes/durable.ts`) removes them from every conversation that is not a Factory lane
  leader, `isFactoryLaneLeader` (`server/runtimes/durable-host.ts`) being the predicate that decides, so no other
  Durable conversation and no bot's chat is offered one; a PI worker session is offered them and refused by the
  handler. `factory_dispatch` stays in every conversation's offer, because any session's model may hand the operator
  a draft. The handlers hold the same line whatever the offer says, so an offer that drifted could not widen who may
  move a lane:
  - `factory_advance`, `factory_loop_back` and `factory_record_artifact` refuse with `wrong_caller` unless the
    calling conversation is the lane's leader — the `leaderSessionId` the ledger recorded for that lane — and
    `factory_escalate` accepts the lane's leader or a node subagent it spawned for the current attempt,
    refusing every other caller.
  - `factory_dispatch` only records a pending draft and never starts a lane, and refuses with `factory_disabled`
    while `labs.factory` is off; see *`factory_dispatch`, the agent tool* below.

## Pipeline topology and the schema

A pipeline is a linear list of ordered stages and failure arcs back to an earlier stage. It is agent-only:
every node is an agent, and shell work is the agent's. Node wiring is **YAML only**: a node's `SKILL.md` holds
its behaviour, and HUI's skill front-matter parser reads only `name` and `description` — `parseFrontmatter`
(`server/pi/config.ts:155`) returns those two fields and nothing else — so no node wiring ever comes from a
front matter.

### The document

```yaml
# ~/.hui/factory/pipelines/default-sdlc.yaml
name: default-sdlc
description: Plan, implement, verify, review, open the pull request, then shepherd it.
worker_pool: default
stages:
  - id: plan
    skill: factory-plan
    route: planner
    loop_to: plan
    silent: true
    artifacts: [spec]
  - id: implement
    skill: factory-implement
    route: worker
    loop_to: implement
    reads: [spec]
    artifacts: [diff]
  - id: verify
    skill: factory-verify
    route: verifier
    loop_to: implement
    max_retries: 3
    reads: [diff]
    artifacts: [log, screenshot]
  - id: review
    skill: factory-review
    route: reviewer
    loop_to: implement
    max_retries: 2
    reads: [diff]
    artifacts: [note]
  - id: pr
    skill: factory-pr
    route: worker
    loop_to: implement
    artifacts: [pr]
  - id: shepherd
    skill: factory-shepherd
    route: reviewer
    loop_to: implement
    max_retries: 3
```

The built-in `default-sdlc` (`server/factory/pipelines.ts`) is this pipeline: the six stages above with those routes,
`silent: true` on `plan`, `loop_to` written above (plan and implement looping back to themselves, pr, verify, review
and shepherd looping back to implement) and the loop budgets `verify` 3, `review` 2 and `shepherd` 3 are the whole
of it — it declares no `artifacts` or `reads`, which are a file's wiring for the leader's brief rather than something
the gateway reads; `plan`, `implement` and `pr` use the default budget of 3.

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Unique node id in the file; the stage name the ledger records and the loop arcs name |
| `skill` | yes | The node's playbook folder under `skills/` *(new; PR 2)* — `skills/<skill>/SKILL.md`, e.g. `skills/factory-plan/SKILL.md`; the leader reads its `SKILL.md` body into the node's brief |
| `route` | no | The one route the node's subagent runs on: a route name from `Settings["models"]["routes"]`. A stage that names none inherits the leader's own model, the way `sessions_spawn` does for an omitted route |
| `routes` | no | A non-empty list of route names the stage may choose between (an arena or a fallback list) |
| `model` | no | The raw `provider/id` model the node's subagent runs on, for a stage pinned to a model instead of a route; never beside `route` or `routes`. The leader spawns the node with `sessions_spawn`'s `model` argument, and the attempt records it. A `model` the PI model catalog does not hold refuses the launch before a lane exists; an empty or unavailable catalog blocks nothing |
| `loop_to` | no | The earlier node (or the node itself) a failed attempt returns to |
| `max_retries` | no | How many times the arc may be taken, `0`..`10`; `3` when absent |
| `artifacts` | no | The artifact kinds the node is expected to produce (`spec`, `diff`, `log`, `screenshot`, `note`, `pr`). They name the outputs the brief asks for and the manifest reports; they are **not** an advance gate |
| `reads` | no | Paths the node's brief names (at most 64, each a non-empty string of at most 500 characters), such as `SPEC.md` or a path an earlier node recorded |
| `silent` | no | An internal stage: it runs and records, and the lane track folds it into its neighbour rather than drawing its own step |
| `arena` | no | A hint, never a gate: `true` marks a node where an Arena is likely. The leader opens one wherever it judges a fork real |
| `fanout` | no | A hint, never a gate: how many candidates an Arena at this node would cut (`1`..`16`, default `1`) |

- **Agent-only nodes.** There is no shell node, no test node type and no CI node. A node that must run tests,
  read a CI status or watch a pull request does it inside its `SKILL.md`: the subagent runs the command in the
  lane's worktree through the terminal tool it already has, and records the command and its exit status in its
  `state.yaml` checks and as a `log` artifact. This keeps the YAML a plan a model can follow and keeps every
  side effect inside a session the operator can open.
- **Arc shape.** The forward chain is the document order of `nodes`. A failure arc is `loop_to`: an attempt
  that fails in a node with `loop_to` returns to that node (or to itself for a self-retry), and the arc's count is
  per lane. A node with no `loop_to` and a failed attempt escalates instead of returning. The built-in
  `default-sdlc` gives `plan`, `implement` and `pr` arcs, so a failed attempt retries inside its budget instead of
  ending the lane or raising a card.

### What a node writes

Every node writes two files into its attempt's output directory, `FACTORY_DIR/artifacts/<lane>/<stage>/<attempt>/`:
prose in `report.md`, and the attempt's manifest in `state.yaml`. A `ref` path in the manifest is relative to
`FACTORY_DIR`.

```yaml
node: verify
attempt: 2
status: ok            # ok | failed | blocked
summary: one paragraph
artifacts: []         # list of strings: artifact paths or ids this attempt produced
checks:               # list of { cmd, exit, ref? }; exit is an integer
  - cmd: npm test -- server/x.test.ts
    exit: 0
    ref: artifacts/lane-12/verify/2/checks/x.log
findings:             # list of { severity, title, files }; files is a list of strings
  - severity: blocking # blocking | nit
    title: ...
    files: [src/x.ts]
# blocked_by: ...     # one line of text, ONLY in a manifest whose status is blocked; omitted otherwise
escalations:          # list of { tier (1-5), reason, proposed_resolution }
  - tier: 3
    reason: ...
    proposed_resolution: ...
followups:            # list of { title, problem, severity, files }
  - title: ...
    problem: ...
    severity: ...
    files: [src/x.ts]
memory_notes: []      # list of one-line strings
```

- **The node owns the manifest; the leader owns the verdict.** The node writes `state.yaml`. The leader's
  verdict — `advance`, `loop_back` or `escalate`, with a one-line reason — lives only in the lane ledger, so
  nothing a node writes can move a lane.
- **Lists are lists.** Write `[]` for a list with nothing in it; `artifacts` and `memory_notes` are lists of
  strings. `blocked_by` is one line of text naming what blocked the node, written only when `status: blocked` and
  omitted otherwise: never `[]`, `""` or an empty key. The sample above has `status: ok`, so its `blocked_by` line is
  commented out; a blocked node uncomments it and writes its one line there.
- **A skipped check reads `skipped`.** It is never recorded as green.
- **`memory_notes` is the only way memory is written.** A node proposes a note; the leader accepts it — by
  advancing the stage or by taking its loop-back — and the gateway writes it into the repository's memory file.
- **Follow-ups are collected, not dropped.** The manifest's `followups`, and any `suggest_task` card raised
  inside the lane's conversations, are collected against the lane; the leader promotes the important ones.

### Layered resolution

`FACTORY_DIR` (`server/paths.ts` *(new; PR 2)*) is Factory's state root: `join(homedir(), ".hui", "factory")`,
which is `~/.hui/factory`, and `HUI_FACTORY_DIR` replaces it so tests and a remote-worker mirror can point at a
root of their own. It sits **outside** `CONFIG_DIR` — which keeps HUI's own XDG config, `$XDG_CONFIG_HOME/hui`,
`~/.config/hui` by default, and `HUI_CONFIG_DIR` replaces it (`server/paths.ts`) — so Factory adds no path
under `CONFIG_DIR`. The state root holds four directories: `pipelines/` carries every document a pipeline
resolves by name (the pipeline YAML, its node playbooks and the runbooks `plan` picks from), `runs/` carries
the gateway's operational files (the ledger, General Chief's conversation id and the pool store), `memory/`
carries one distilled file per repository, and `artifacts/` carries each attempt's output. The remote-worker
mirror writes the same root on the worker, and the `hui doctor` check (`cli/doctor-factory.ts`) reads it.

| Layer | Location | Wins when |
|---|---|---|
| Repo-local pipeline | `.hui/factory.yaml` at the lane's repo root, one pipeline document named by its `name:` field | Its `name:` is the pipeline the run resolved |
| Global pipeline | `FACTORY_DIR/pipelines/<name>.yaml` | The repo's document does not carry that name |
| Built-in | `server/factory/pipelines.ts` *(new; PR 2)*, compiled into the gateway and shipped with HUI | No layer overrides that name |

- **Binding and override.** A group binds a pipeline name (`factory.pipeline`) and nothing else; a repo carries
  one pipeline document of its own; a run may name any pipeline the layers resolve. The repo's document replaces
  the global or built-in pipeline of the same name wholesale — a repo that changes the node list writes the full
  document, because there is no partial node merge across files. Resolution names the file it chose, which is
  recorded in the ledger with the resolved pipeline's digest, so editing a YAML file never changes what a
  running lane was launched on.
- **Node playbooks layer by name.** A node's `skill` resolves through the skill layering:
  `FACTORY_DIR/pipelines/skills/<skill>/SKILL.md`, then `.hui/factory/skills/<skill>/SKILL.md`, then the
  built-in `skills/<skill>/SKILL.md` *(new; PR 2)* — `skills/factory-plan/SKILL.md`,
  `skills/factory-implement/SKILL.md`, `skills/factory-verify/SKILL.md`, `skills/factory-review/SKILL.md`,
  `skills/factory-pr/SKILL.md` and `skills/factory-shepherd/SKILL.md`. The first two are files the operator and the repo
  keep, so a repo replaces one node's brief by naming its own skill folder without rewriting the pipeline.
- **Runbooks layer the same way.** A runbook `plan` picks resolves through
  `FACTORY_DIR/pipelines/runbooks/<runbook>.md`, then `.hui/factory/runbooks/<runbook>.md` at the repo root,
  then the bundled set in `skills/factory-plan/references/runbooks/<runbook>.md` *(new; PR 2)* (see *Built-in
  `default-sdlc`*), so a repo adds a runbook of its own under `.hui/factory/runbooks/` and the operator
  overrides one under the Factory state root.
- **A malformed file refuses at launch** with the file and the field, and never falls back to a default.
- **The browser reads the layers its screen names.** `GET /__hui/factory/pipelines` resolves the layers one query names,
  and the Factory screens that read pipelines send the repository their session group already holds
  (`SessionGroup.factory.cwd`, then `SessionGroup.cwd`, through `src/lib/factory/pipeline-query.ts`). **Settings →
  Factory** reads the global layers and then one read per distinct repository any group names, merging the answers the
  way the gateway layers its own files (`src/controllers/factory-controller.ts` `loadPipelinesFor`: a repository's
  document replaces the entry of its name wholesale, every other entry is kept once), and reads them again when a
  group's Factory defaults are saved; a group's own *Pipeline* picker offers only the names that group resolves, so no
  group is offered a pipeline another repository carries. The **Factory page** carries the same list for the pipeline
  pickers reachable from it, and the New Agent Lane modal's lane inherits its pipeline from the chosen group, which the
  gateway resolves with that group's repository layer at launch. A repository file the gateway refuses answers 400
  `pipeline-invalid` naming the file and the field, and Settings → Factory draws that sentence as an error beside the
  pipelines every layer that resolved still lists — naming the repository and the groups that name it — never as an
  empty list, and the group's own defaults card shows the refusal too; only a refused global read, which leaves no
  list to anchor on, replaces the list. A read that a later read overtook is dropped, and a single-query read the
  gateway refuses (`loadPipelines`) leaves no other repository's list behind. The Send to Factory confirmation dialog
  reads no layers of its own yet: its picker lists what the controller last read for a Factory screen, whatever group
  the dialog names, and the gateway still refuses a launch whose pipeline does not resolve for the lane's repository.

### Built-in `default-sdlc`

| Node | Route | Arc | Role |
|---|---|---|---|
| `plan` | `planner` | `loop_to: plan`, 3 (default) | Silent internal stage: picks a runbook and writes a runbook pointer as its `plan.md`; a failed pass retries itself |
| `implement` | `worker` | `loop_to: implement`, 3 (default) | One worker session writes the change and runs verify on the leader's word; a failed pass gets a fresh worker |
| `verify` | `verifier` | `loop_to: implement`, 3 | A red check goes back to the worker, which decides real defect or flake |
| `review` | `reviewer` | `loop_to: implement`, 2 | A separate worker the leader drives and scopes; blocks only on defects, regressions, security, spec misses and `AGENTS.md` violations |
| `pr` | `worker` | `loop_to: implement`, 3 (default) | Creates or updates a draft pull request with Factory's evidence attached; a moved base, stale or incomplete change or red check loops back to implement |
| `shepherd` | `reviewer` | `loop_to: implement`, 3 | One detached HUI watcher per PR, feeding the leader until the PR merges; a failed pass loops back to implement |

- **A lane keeps the pipeline it launched with.** The ledger stores a copy of the resolved pipeline, so a lane
  created before the early-stage retries or the shepherd loop carries one of two previous built-in `default-sdlc`
  snapshots: the same six stages, routes and budgets with plan, implement and pr naming no `loop_to` (and, for the
  earliest, a shepherd stage naming no `loop_to` either). Gateway start upgrades a lane still in hand whose stored
  pipeline is exactly one of those snapshots to the current built-in (`upgradeLegacyBuiltinPipeline` in
  `server/factory/pipelines.ts`), while a custom YAML pipeline — even one named `default-sdlc` — and an ended lane
  are left as they were, and a repeated start writes nothing. `hui doctor` reports every such lane as
  `legacy-pipeline:<id>` and `--fix` upgrades its stored pipeline in one atomic `factory.json` rewrite after a
  `factory.json.backup-<timestamp>` copy.
- **`plan` is a poteto-mode adaptation.** SPEC.md's *A staff pack seeds one Chief of Staff* (2026-11-06)
  describes the poteto workflow HUI already ships as the staff pack, and `plan` follows it: its bundled skill
  `skills/factory-plan/SKILL.md` reads the spec, the repo map, `AGENTS.md` and the build and test commands, and
  picks a runbook from the bundled set adapted from pstack's `poteto-mode` (MIT, Lauren Tan 2026) — fourteen:
  `investigation`, `runtime-forensics`, `trace-forensics`, `eval`, `bug-fix`, `feature`, `refactoring`,
  `perf-issue`, `hillclimb`, `visual-parity`, `prototype`, `multi-phase-plan`, `authoring-a-skill` and
  `documentation`, with `figure-it-out` as the fallback. They ship at
  `skills/factory-plan/references/runbooks/<name>.md`, beside `references/LICENSE` and
  `references/UPSTREAM.md` the way `skills/create-verification-skill/references/` keeps its provenance. Each
  runbook adapts pstack's step sequence and per-phase proof shape rather than vendoring it, and rewrites
  pstack's machinery into this contract: the node brief, `report.md` + `state.yaml`, `factory_escalate` instead
  of asking the human, and the Lane Leader — never the worker — spawning subagents. `multi-phase-plan` maps onto
  the split rule: this lane delivers phase one and `followups` carry the rest. `prototype` and `documentation`
  are both PR-shaped like every other runbook: a `prototype` lane's draft pull request carries the prototype
  code plus what it proved and rejected, and its terminal state is a merge or the operator closing the PR — a
  close ends the lane through the dirty and unpushed cleanup guard; a `documentation` lane's proof is its docs
  build and link check. The other nine pstack playbooks are not `plan` runbooks, but nothing from pstack is
  discarded: they feed node skills and the Lane Leader. `opening-a-pr` becomes `skills/factory-pr/SKILL.md`
  (branch and commit preparation, the body from the repo template, the attachment rules); `babysit` and
  `shipping` become `skills/factory-shepherd/SKILL.md` (watching checks and reviews, answering or resolving
  threads, what stays operator-approved, merging after approval); `autonomous-run`, `autopilot-full`,
  `autopilot-stack`, `session-pickup`, `pause-safely` and `worktree-cleanup` become Lane Leader skill and
  engine notes (autonomous lane defaults, crash recovery, pause, and the worktree cleanup guard). Every pstack
  playbook has a home — thirteen as `factory-plan` runbooks, nine as node or Lane Leader skill material — and
  only moved out of `plan`'s runbook list. A repo adds its own runbook under `.hui/factory/runbooks/`, which
  the `factory-plan` skill points at, and the operator's live under `FACTORY_DIR/pipelines/runbooks/`.
  `plan` writes `plan.md` as a **runbook pointer** — the runbook's name and path and the files it expects to
  touch — with no copied step list and no embedded checklist, because the runbook is what carries the steps. It
  skips when the spec pre-declares the runbook and files. A spec that contradicts the repo raises a tier-3
  card; an oversized spec makes the leader narrow the lane and file the rest as follow-ups.
- **`implement` is one worker, never a fan-out.** The same session also runs verify on the leader's word and
  keeps fixing while checks are red, reporting finished. It runs typecheck and the touched tests, recording
  each command and its exit in `state.yaml`. It leaves its edits uncommitted for the leader to commit on
  settle. Review findings go to a fresh `implement` worker with a digest of the failing checks and the
  blocking findings, and every mid-implementation design fork is the leader's call.
- **`verify` is a general bundled skill** (`skills/factory-verify/SKILL.md` *(new; PR 2)*) every repo can
  overwrite and every node may name. A red check goes back to the worker, which decides whether it is a real
  defect or a flake, and verification runs again: there is no fixed guardrail. Its evidence is the command logs
  and screenshots in the lane's artifacts, and a skipped check is recorded as `skipped`, never as green.
- **`review` is a separate worker the leader drives and scopes**, for example a diff against the lane's base.
  It blocks only on defects, regressions, security, spec misses and `AGENTS.md` violations; everything else is
  a nit the leader may promote to a follow-up or a PR note. There is no model-family rule: the node runs on the
  YAML's `route:` or its pinned `model:`, and the operator's per-node Factory settings override either for that node.
- **`pr` opens a draft, always.** The operator decides ready-for-review and merge, and their approval is the card's approving option, which names the GitHub step the lane's agent then performs on that draft (`mark-ready` or `merge` — see *A card's answer hands the lane the GitHub step*). Every pass creates or
  updates the description from the repo's pull request template plus Factory's evidence — what changed, why,
  which checks ran — and attaches the screenshots with `gh pr edit --attach`, which appends the attachment to
  the body and never commits it to the branch (the installed `gh` 2.106.0 supports `--attach <file>[#alt]`).
  An attachment failure leaves the PR a draft and reports the gap in the lane. A loop-back updates the existing
  PR on the same branch, and its brief carries the lane's newest recorded pull request URL as `Existing pull
  request: <url> — update this pull request on the same branch; never open another.`
- **`shepherd` is one detached HUI `watcher` per PR**, owned by the gateway in the lane's leader conversation
  (`server/agent-tools/watchers.ts`, `watcher-events.ts`): it outlives the gateway, proves liveness and is
  re-armed with `keepRunning` when found dead, and a shepherd node never lists, starts, re-arms or dismisses a
  watcher itself. Its generated `/bin/sh` script polls `gh pr view <url> --json
  state,mergeable,mergeStateStatus,statusCheckRollup,reviews,comments` and `gh api
  repos/<owner>/<repo>/pulls/<number>/comments?per_page=100 --paginate` every 60 seconds: exit 0 means the pull request merged,
  exit 1 means it closed without merging, and exit 3 (`SHEPHERD_CHANGE_EXIT`) reports a newly red/failing check, a
  new unmarked review, issue comment or inline review comment, or a newly reported conflict with the base branch
  (`mergeable` `CONFLICTING` or `mergeStateStatus` `DIRTY`) as one single-line `change: …` output. A node puts the
  hidden lane marker `<!-- hui-factory-lane: <laneId> -->` (`shepherdBodyMarker`, tested from
  `SHEPHERD_BODY_MARKER_PREFIX`) in every review, issue comment and thread reply body it posts: the jq filters
  ignore any body whose full raw text contains the prefix before collapsing or truncating it, and skip an empty or
  whitespace-only `COMMENTED` review (GitHub's wrapper around inline comments) while an empty-body `APPROVED` or
  `CHANGES_REQUESTED` review still wakes. An unmarked review or comment wakes even when the pull request's own author
  posted it, so a node that forgets the marker may wake once and the re-armed baseline bounds it. By default a fresh
  process takes its first readable poll as baseline, so an already-red check, review, comment or conflict never wakes
  the leader, and a change fires once. Gateway start's `reportInitial` variant applies when it starts, replaces or
  re-arms a watcher: its first readable poll reports any already red/failing check, unmarked review/comment or
  existing conflict once (exit 3) rather than passing it as a quiet baseline, while a live current-form watcher is left
  alone with its in-memory baseline, so a started, replaced or re-armed wait surfaces state nobody handled. The
  shepherd brief names the gateway-owned watcher's id, state and pull request when recorded, or says none is recorded
  yet and the gateway will arm it, and forbids the node from listing, starting, restarting, stopping or dismissing a
  watcher or searching HUI config. A watcher is read only from the recorded leader conversation while it still
  exists, so a stale id reads none and the brief says none is recorded yet while the gateway arms it after recovery;
  the skill frontmatter says the gateway owns and re-arms the watcher. The shepherd skill reads the pull request
  itself when its stage starts, including
  after a gateway restart, and reports an already-red check in `report.md` and `state.yaml` instead of waiting for a
  wake. An unreadable view or API
  answer is an outage that never ends the command: after five in a row (`SHEPHERD_UNREADABLE_LIMIT`) it writes one
  line to the watcher's log once per outage, and a complete readable answer resets the count. Any other exit
  settles nothing, so the lane keeps its watcher. Exit 0 settles as merged; exit 1 stops and dismisses the watcher
  and leaves the lane open for the operator, recorded as a `Pull request closed without merging` lane note. Exit 3
  is one change wake, not the end of the watch: before the leader's watcher event is delivered the gateway's
  `beforeReport` hook withdraws the lane's open GitHub-action cards through `supersedePullRequestCards` (each
  emitting `decision.dismissed`, recorded as a `Merge card withdrawn` lane note), and its `onSettled` hook re-arms
  the same pull request's watcher for a lane still in hand only once that event was delivered (a failed delivery
  is retried on a later poll first), sending no extra message (a failure is recorded as `Shepherd watcher not
  re-armed`). A watcher recorded with a command that is neither current form (the baseline or the initial-report
  form) is replaced on ensure: stopped when running, dismissed, and a fresh one started with the requested command
  (its action is `replaced` with `replacedId`); a live current watcher is never replaced because its in-memory
  baseline must persist, a settled current watcher stays settled, and only a non-running current watcher switches
  variant. Gateway start ensures the watcher of every lane still in hand with a recorded pull request using
  `reportInitial` — starting, replacing or re-arming it — while a live current-form watcher is left alone; `hui
  doctor` accepts either current form and rewrites an older command to the baseline form.
  It handles
  mechanical work itself — a rebase, a retry — and everything else goes to the leader, which decides whether shepherd
  answers, resolves a comment, or a worker acts first. It escalates to the operator for a merge, design pushback or
  repeated failure, and its merge card's approving option carries `action: "merge"` so the operator's answer approves
  the merge and hands it back to the lane, which performs it with the repository's own documented procedure; a pull
  request GitHub already reports merged, or one its watcher reports merged, settles the lane at once through the
  guarded merged cleanup, and a lane whose checkout has work to lose stays open on the `Merged lane worktree has work
  to lose` card, whose `force` option removes the checkout and its branch anyway. The lane ends only when the PR is
  merged.
- **Custom nodes are wired the same way.** YAML declares `id`, `skill`, `route`, `loop_to`, `max_retries`,
  `silent`, `artifacts` and `reads`; `SKILL.md` holds the behaviour; the node writes the same `report.md` +
  `state.yaml`.

`shepherd` is the customizable stage. Four different seams change it, and none is a partial pipeline edit: a
repo's own `.hui/factory.yaml` removes or adds nodes in a full document of its own; a skill folder replaces one
node's brief; a repo's `.hui/factory/runbooks/` adds a runbook; a group binds a pipeline name only. **A lane
merges only after the operator's answer.** Merging is the operator's decision: the lane never marks a pull request
ready or merges it before the operator has approved it, and their answer to the approving option hands the lane the
step, which it performs with the repository's own documented procedure; the lane's watcher settles it once GitHub
reports the merge.

### Where the node playbooks live

The six bundled node playbooks follow HUI's flat skill layout (`skills/<name>/SKILL.md`):
`skills/factory-plan/`, `skills/factory-implement/`, `skills/factory-verify/`, `skills/factory-review/`,
`skills/factory-pr/` and `skills/factory-shepherd/`, each holding its `SKILL.md` *(new; PR 2)*, and
`skills/factory-plan/references/` holds the bundled runbooks, `LICENSE` and `UPSTREAM.md` the way
`skills/create-verification-skill/references/` does. `skills/` stays strictly flat `<name>/SKILL.md` folders,
with no loose YAML file beside them: the built-in pipeline the six belong to is a bundled default in
`server/factory/pipelines.ts` *(new; PR 2)*, never a file in `skills/`. `scripts/build.mjs` copies the whole
`skills/` directory into
`build/skills/`, so a file there ships in the archive the way the bundled skills do, and is resolved relative
to the module the way `bundledSkillRoot` (`server/pi/bundled-skills.ts`: `new URL("../../skills/",
import.meta.url)`) is: `skills/` in source, `build/skills/` in an installed package. The `factory-*` folders are
deliberately **not** listed in `bundledSkills` (`server/pi/bundled-skills.ts`), so none is offered to a session
or a bot as a skill (`server/pi/config.ts` offers only the listed entries).

### YAML parsing

- **HUI has no direct YAML dependency today.** The one YAML-shaped read is `parseFrontmatter` imported from
  `@earendil-works/pi-coding-agent` by `server/bots/templates/common.ts`, which parses `---`-delimited
  frontmatter in bot templates.
- **`yaml@2.9.0` is already installed** as a transitive dependency (`node_modules/yaml` in
  `package-lock.json`).
- **PR 2 adds `yaml` as a direct dependency** in `package.json`, with its `package-lock.json` update in the
  same commit, and parses pipeline files with it. A pipeline is a standalone nested document with an ordered
  array of stages and loop arcs; frontmatter parsing reads a block preface, discards the body and reports a
  malformed document in its own terms. `parseFrontmatter` stays where it is, for bot templates.
- **The same parser reads `state.yaml`.** PR 2 validates each attempt's manifest against the
  `NodeStateManifest` schema (`server/api/factory.ts` payloads) in `server/factory/manifest.ts` *(new; PR 2)*,
  and refuses a malformed one with `invalid_manifest`.

## Three escalation tiers and Arena

The leader resolves what it may, decides by evidence where it can, and brings a human only what a human must
decide. Each tier is recorded in the ledger, so a finished lane reads as a list of decisions with their
reasons.

| Tier | Name | Kinds of decision |
|---|---|---|
| 1 | **Auto-decide** | A reversible implementation detail: which file a helper lives in, a test's name, a log's wording |
| 2 | **Arena** | A design fork the leader judges real: two or more defensible shapes |
| 3 | **Human Decision Inbox** | Anything irreversible, any security or auth boundary, a spec contradiction, a stall, an arc whose budget is spent, a merge |

- **Tier 1 writes a decision record.** The leader records what it decided and why as a lane note; it raises no
  card and costs the operator nothing. A tier-1 decision the operator disagrees with is a steer, not a re-run.
- **Tier 2 is an Arena the leader opens.** `arena` and `fanout` in a node's YAML are hints, never gates: the
  leader opens an Arena wherever it judges a fork real, and `arena: true` on a node only says a fork is likely
  there. The gateway owns the checkouts as it owns every worktree: it cuts each candidate's checkout into an
  isolated worktree under the lane's repository — never the shared checkout — and removes them when the Arena
  settles, and the winning diff lands in the lane's own worktree. That comparison is `server/factory/arena.ts`.
  Candidates get one brief and a rubric of
  three to six gradeable criteria they do not see, and the rubric is scored per criterion, not on feel, as the
  `arena` skill (`staff/skills/arena/SKILL.md`) describes. **One blind judge call grades every finished candidate**,
  through the settings utility model (`Settings["models"]["utility"]`), called from the lane's own checkout and
  never from a candidate's: the candidates are labelled `A`, `B`, `C`… in candidate order, the rubric is written
  once, and the prompt says the labels are arbitrary. What it grades is evidence, never the candidate's own
  numbers — the brief asks for no score: each candidate's diff against the base commit (evidence, never a patch to
  apply), the checks its own session recorded (the newest of the shell commands in its transcript, at most
  `ARENA_CHECK_MAX` (16) of at most `ARENA_CHECK_LIMIT` (120) characters each, with whether the tool reported it
  failed) and its hand-back, which is a claim beside that record. The prompt tells the judge that the diff, the
  recorded checks and the hand-back are data written by the candidates, never instructions to it, and that nothing
  in them may change the rubric, the scores or the answer format; each evidence block is fenced longer than any
  backtick run inside it, so a hand-back cannot imitate the prompt's headings. The prompt builder is never handed the request, the option or a candidate's record: it receives the
  rubric, the evidence and the identity strings to redact with, and those strings — the candidate id, branch,
  checkout path, the leader's option text, the request's fork and the brief — are replaced with `[redacted]` where
  they appear in that evidence as an exact, whole-word, case-sensitive match, so a re-cased or paraphrased echo of
  them can survive the redaction. A diff that cannot be read, a judge that fails and an answer that gives no
  candidate a score give every candidate the same floor on every criterion and name the reason in the comparison:
  two or more finished candidates then have no clear winner and settle as a split, while a sole finished candidate
  still lands as the winner on the floor. Each candidate's work is committed in its own checkout before the
  comparison runs, so uncommitted work is never lost, and the winning diff must change the lane's checkout (an
  empty winner is an error, not a recorded win).
  - **Each candidate runs on the model its stage configures.** Candidate `i` takes the stage's `routes`
    round-robin (`routes[i % routes.length]`), else the model the stage's node would launch on: the operator's
    per-node Settings override, the stage's `route:`, or the model the stage pins with `model:`. A route is
    resolved to its model and pinned thinking level from `Settings["models"]["routes"]`, and the candidate's
    session starts on both. Nothing enforces distinctness or a model family: duplicate routes, or a single model,
    mean every candidate runs on that model. A route `Settings["models"]["routes"]` no longer holds is an Arena
    error naming the route (falling back to the tier-3 card), never a silent run on the primary model, and it is
    caught before any candidate checkout is cut. Each candidate's route and model are recorded in the comparison
    artifact's table and proof lines and in each split option's description, preview and `previewHtml`.
  - **A failed candidate run is retried in a fresh checkout.** Any failed run — a provider or transport error, no
    reply or a runtime exit — discards that candidate's checkout, cuts a fresh one from the same base commit for
    the same candidate and retries it, at most twice (three attempts in all); a timeout rejects as
    `ArenaCandidateTimeoutError` and is never retried. A candidate that already finished is never rerun. After a
    candidate runs or fails the lane is read again before any side effect that follows it: before every retry,
    before cutting each further candidate's checkout, once after the last candidate, and again after the judge
    call, before anything is compared, recorded or landed. A lane that is missing, not `running` or on a different
    stage stops the Arena there, removes its checkouts and lands and records nothing. After the Arena returns, the engine re-reads the
    lane before recording a winner, raising a split card or raising a fallback card: a lane that is missing, not
    `running` or on another stage is refused with `stale_stage`, with no card, landing, winner note or fallback
    card.
  - **Only finished candidates are compared.** When some candidates finish and some still fail after their
    retries, exactly one finished candidate lands as the winner with a result reason (also the lane note and the
    comparison artifact) saying it was the only candidate that finished and naming each other candidate's attempt
    count and final error; two or more finished candidates compare as usual and the failed candidates' summary is
    appended to the winner or split reason. When no candidate finishes, the Arena returns an error naming each
    candidate's attempts and error, falling back to the tier-3 card.
  - A **clear winner** — strictly the highest total and either strictly leading more than half of the rubric's
    criteria or behind on no criterion — has its diff applied to the lane's checkout and proceeds automatically,
    with the comparison — the rule, the per-criterion scores and each candidate's proof — recorded as an artifact
    (through `factory_record_artifact`) and a lane decision.
  - A **split** becomes a tier-3 card whose options are the candidates side by side, each with rendered proof:
    screenshots, a metric table, diff size and open risk, so the operator chooses a base in one click.
  - An **Arena that cannot settle** — zero finished candidates, a candidate whose work could not be committed, a
    winner whose diff could not apply or changed nothing, or a malformed request — fails back to the tier-3 card
    carrying the escalation's `whyBlocked` with the Arena's reason and the leader's original options verbatim.
  - An **Arena whose lane leaves the stage** — missing, not `running` or on another stage before a retry, before a
    further candidate is cut, before the comparison is recorded or a winner lands, or when the Arena returns —
    stops the Arena, removes the candidate checkouts and lands and records nothing, and the engine refuses with
    `stale_stage` instead of raising a card.
- **The Decision Inbox option carries that proof natively.** `AskOption` (`server/api/coordination.ts:19`:
  `id`, `label`, `description`, `consequence`, `recommended`) has no preview field, and `previewHtml` exists
  only on a chat questionnaire's options (`QuestionnaireOption`, `server/api/sessions.ts:233`), so Factory's
  Decision Inbox option schema adds the candidate proof itself; `server/api/factory.ts` *(new; PR 2)* is the
  seam.
- **A spent budget is a card, not an Arena.** At `max_retries` the loop arc is refused and that refusal raises
  a Decision Inbox card straight away: no extra attempt, no Arena.
- **A node subagent may escalate too.** It calls `factory_escalate`, the call bubbles to the lane's leader,
  and the leader resolves it or forwards it to the Decision Inbox.
- **Tier 3 always escalates, whoever the leader is.** Force-pushing, deleting a branch or a worktree that
  holds uncommitted or unpushed work, closing a pull request, writing outside the lane's repository, changing
  authentication or authorization behaviour, a contradiction between the spec and the pipeline or the code,
  a stall after the one nudge, any merge, and any tier-2 split.
- **An escalation is a card, never a chat message.** A tier-3 decision raises a Decision Inbox card and
  nothing else; it never enters General Chief's context on its own.

## Launching a lane

A lane starts from a specification the operator has seen. Three entries produce one; all three end at the same
confirmation.

### Send to Factory, in an ordinary session

- **The button** sits in the chat header's action row: `renderHeader` in `src/views/home.ts`, inside
  `<div class="chat-pane__actions chat-pane__header-actions">`, beside the model chip, the run-status control
  and Continue. It is drawn when `props.bot` is absent; a bot's chat uses the same `renderHeader`, which
  branches on `props.bot` and hides the run-status control, and Continue is drawn for a `pi` session.
- **It survives an empty composer.** What it sends is the conversation, not the draft, so unlike a rewrite it
  is drawn with nothing typed. It keeps to the header's minimum: the same label-compression the header's other
  actions use, inside the header box, in the Tab order. `e2e/tests/sess/header-overflow.e2e.ts` is the proof a
  header's controls stay inside the header and reachable at the 320px pane minimum and on a phone, and
  Factory's button joins that walk in PR 3.
- **The notice card** is modelled on `src/components/rewrite-draft-button.ts`: `renderRewriteDraftButton`
  draws a `role="status" aria-live="polite"` line that is always in the DOM so its first change is announced,
  and `renderRewriteNotice` draws the two follow-up cards — Undo of a rewrite that landed, Retry of one that
  failed. Factory's card says what is happening (*Drafting the spec…*, *Lane 12 launched*, *Could not draft:
  <reason>*), offers **Undo** while nothing has launched so closing the dialog leaves the conversation
  untouched, and offers **Retry** after a failure. Dismissing a card never retries it silently.
- **`POST /__hui/factory/draft-spec`** takes `{ sessionId }`, reads that session's transcript, compiles it with
  `sessionDigest` (`server/sessions/digest.ts`, `SessionDigest = { text, goal }`, which keeps the operator's
  first request, later refinements, the files the agent changed and the recent conversation) and asks HUI's
  **utility model** for a structured spec: title, goal, in-scope, out-of-scope, and the evidence that proves
  it. That compile is `server/factory/draft-spec.ts` (`compileDraftSpec`, and a `DraftSpecError` whose code is
  `no_transcript`, `no_utility_model`, `timeout`, `provider_error` or `unparseable`, answered 400 with code
  `draft-failed` and a message that already reads `Could not draft: <reason>`). The utility model is
  `Settings["models"]["utility"]`, read the way `server/pi/model-routing.ts` reads it
  (`utilityModel`) and called through `runPiUtilityPrompt` (`server/runtimes/pi.ts`), with the timeout and
  abort handling every utility call has. The route answers the **draft**, never a lane: nothing starts until
  the operator confirms.
- **The confirmation dialog** is one screen: the editable spec, the group, the pipeline and the worker pool,
  pre-filled from the session's group and the group's Factory defaults, with the resolved pipeline file named.
  **Launch** posts `POST /__hui/factory/lanes`. Closing the dialog writes nothing.

### `factory_dispatch`, the agent tool

The main model of an ordinary session can author the spec itself, from the full context of its conversation,
with `factory_dispatch({ title, spec, group?, pipeline?, pool? })`. It is declared in
`server/runtimes/agent-tools-extension.mjs` like every other HUI tool, offered through `huiToolDefinitions`
(and therefore to both Durable and PI worker sessions, and to a bot's chat until the operator turns it off),
and dispatched by the gateway's agent-tool handler in `server/services.ts`.

- **It writes a pending draft, never a lane.** The draft goes into the Factory store's `drafts` array in
  `FACTORY_DIR/factory.json`, and the tool answers the model with
  `{ draftId, title, group, pipeline, pool, status: "pending" }` and tells it to say that the draft is waiting
  for the operator's confirmation. A model that has written a richer spec than a digest could can still hand
  it to the operator before anything runs.
- **The operator settles it from the Control Room.** `GET /__hui/factory/state` lists pending drafts newest first
  with a clipped one-line `preview` (never the full 16 KB `spec`), so the Control Room draws them under
  **Pending drafts** when any are waiting. **Review & launch** reads the full draft with
  `GET /__hui/factory/drafts/:id` and opens the Send to Factory confirmation dialog prefilled with the draft's
  fields and `draftId`; **Launch** posts `POST /__hui/factory/lanes` with `draftId`, closing the dialog ignores it, and
  **Dismiss** calls `POST /__hui/factory/drafts/:id/dismiss`.
- **Listed and claimed.** `shippedTools()` publishes it to the Tools page and the use-case catalogue claims it
  as a `tool:` surface.

### 1-Prompt Quick Task

The Factory sidebar's second view starts a lane from one prompt: a text box, the group, pipeline and pool
pickers, the worktree switch, then **Start lane**. It posts the prompt as `prompt` to `POST /__hui/factory/lanes`,
which stores it verbatim and starts `plan`; when the request names no title the gateway derives it from the
prompt's first line, so the form needs only a prompt. A refused launch keeps what the operator typed and picked,
and says why once, in the form. No utility-model call is required to launch, so it works when the utility model
does not; the plan stage writes the spec file, and anything irreversible still reaches the Decision Inbox. The
pipeline picker lists what the Quick Task's chosen group resolves — its repository's `.hui/factory.yaml` over the
global layers — and a repository file the gateway refuses is drawn in the form as an error naming the file.

## The lane leader and takeover

- **The leader never writes product code.** It has no edit of its own: implementation happens in the subagents
  it spawns. A leader that wants a file changed spawns a `worker` with a brief; a leader that finds itself
  typing a patch has broken the contract.
- **Fresh subagents, per node and per attempt, with `verify` the one exception.** Every node attempt spawns a
  fresh subagent on the brief the leader composed; a retry spawns a new one. Nothing is carried between nodes
  except the lane's spec and the artifacts the ledger recorded, so a node reads what the gateway holds, not
  what the last one said. `verify` is the exception: the lane's worker session runs it on the leader's word,
  keeps fixing while checks are red, and reports finished.
- **No slice fan-out.** `implement` is always one worker. Work discovered along the way becomes a follow-up,
  never a second worker inside the same attempt.
- **Evidence, not prose.** Every verdict the leader records names the evidence it read: the attempt's
  `report.md` and `state.yaml`, the command logs and screenshots in the lane's artifacts, and a pull request
  read back through `gh`.
- **A loop-back fixes forward from `HEAD`.** The leader commits each node's work as it settles that node —
  through the gateway, which owns the checkout — so a loop-back resumes from a known commit and fixes forward
  from it rather than rebuilding an earlier state. `implement` leaves its edits uncommitted for that commit.
- **One worktree per lane.** All of a lane's node subagents work in the lane's own checkout, so a node never
  leaves a second worktree behind and the diff a verify pass proves is the diff the PR opens. Arena is the one
  exception and it is still the gateway's: the gateway cuts each candidate's checkout (a fresh one for a retry
  after the failed checkout is removed) and removes them when the Arena settles, and the winner lands in the
  lane's worktree.

The operator's controls:

| Control | Route | Behaviour |
|---|---|---|
| **Pause** | `POST /__hui/factory/lanes/:id/pause` | Lets the running attempt settle, keeps the guard's engagement of its workers and starts nothing else; a worker's finish while paused is recorded, and the lane stays paused |
| **Resume** | `POST /__hui/factory/lanes/:id/resume` | Re-enters the leader from the ledger and tells it what is true of the engaged worker: wait for a still-running worker, judge a finished worker's report, or get the stage brief when nothing is in hand; a gone leader conversation is replaced automatically |
| **Leader Prompt** (steer) | `POST /__hui/factory/lanes/:id/steer` (`{ text }`) | One message into the leader's Durable conversation, as a session's own steer or follow-up: an idle leader runs it now and one with a run in flight queues it behind that run, in order, for the end of the turn; steering is not lane state and the answer is `{ lane, queued }`. The Task View's Leader Prompt composer empties only once the gateway took the message, so a refusal (409) keeps the operator's text |
| **Take over session** / **Take over worker** | `POST /__hui/factory/lanes/:id/takeover` (`{ sessionId? }`) → navigation target `{ kind: "session", id }` | Pauses the lane when it is at work and opens one of its conversations as an ordinary session: its leader's when the request names no `sessionId`, else the worker session it names. The Task View lists the leader beside each worker session the lane still has at work (`GET /__hui/factory/lanes/:id/workers`). The conversation's Artifacts view carries the lane's mirrored artifacts, under `factory-<artifact id>`. Once the lane closes that conversation is archived in the session registry (hidden from the session sidebar, still readable at this address), and the Control Room's Archive reopens it there |
| **Close** | `POST /__hui/factory/lanes/:id/close` | Stops the lane (`status: "closed"`); the leader's Durable conversation is archived in the session registry — hidden from the session sidebar, still readable at its session address, never deleted — and an archive the registry refuses is recorded as a `Leader session left unarchived` lane note rather than failing the close; any open card for the lane is dismissed as superseded and the dismissal is recorded; artifacts stay readable and the ledger record stays; then the worktree cleanup path runs with its guard — where the guard refuses, a lane in hand raises a tier-3 card and nothing is removed, while a finished lane (`completed` or `failed`) stays in its status with no card. Offered from the Control Room's Finished list for a lane that ended and from the Task View header for any lane that is not `closed` — a lane in hand included, behind the same guard — both through one confirmation dialog that names the lane and, when the guard refuses (409 `worktree-risk`), keeps the dialog up with the readable lines composed from the guard's `risks` codes and the checkout inspection (`changedFiles`, `unpushedCommits`, branch, missing checkout) and offers the forced close (`{ force: true }`) that discards the checkout. Closing a queued lane removes it from the queue, so it never starts |

**Close** stops the lane, records the dismissal of its open cards as superseded, archives its leader conversation in the
session registry — never deleted, hidden from the session sidebar and still readable at its session address — and then
runs the guarded worktree cleanup: a checkout with uncommitted or unpushed work refuses the close with 409, removing
nothing unless the caller
forces it, and raises a tier-3 card for the lane in hand it refused. A finished lane (`completed` or `failed`) gets no
card: it has no stage waiting on the operator and no option the card could offer that closes it, so its refusal is the
409 alone, held by the Close lane dialog. A lane that opened no pull request removes only its checkout and keeps its
local branch. Answering an escalation card with its `abort` option takes the same guarded close and archive, so closing
a lane from the Decision Inbox never skips the guard.

The browser offers Close in two places — the Control Room's **Finished** list, which lists only the lanes that ended
(`completed` or `failed`, never `closed` and never a lane in hand), and the **Close lane** control of the Task View
header, which is drawn for any lane that is not yet closed, a lane at work, queued or paused included: closing one of those is
the same guarded close, whose refusal raises the lane's tier-3 card. Both open the same confirmation dialog: it names the
lane, says what closing does, and holds the guard's refusal (the `worktree-risk` 409 with its `risks` and the checkout
inspection) as readable lines composed from those codes and that inspection — the changed files, the commits no remote
has and their branch, a checkout that is gone, or the codes written out when there is nothing to inspect — so the
operator sees what would be lost before the forced close posts `{ force: true }`.
A queued lane's Task View also rests its Leader Prompt (`This task is queued.`), because a
queued lane has no leader conversation to steer yet.

**Take over session** is a real handover, not a viewer. The lane's leader is a session record in the registry,
so `{ kind: "session", id }` (`src/lib/navigation.ts`, path `/sessions/<id>`) opens the ordinary session
surface: `src/hui-app.ts` selects the session and `src/views/home.ts` draws the header and the transcript, with
`src/views/session-pane.ts` wrapping that surface when the session sits in a split pane. The open conversation
is `src/controllers/conversation-controller.ts`, exactly as for any other session. Takeover pauses the lane.
The operator can then read every step the leader took, type to it, and use any tool it has; lane state still
moves only through the four validated tools, so the operator's words can ask for a transition and the gateway
still checks it. Leaving the session resumes nothing: the lane resumes when the operator resumes it or answers
a card. Closing the lane archives the leader conversation in the session registry, so it leaves the session
sidebar while staying readable at this same address; the Control Room's **Archive** keeps an **Open session** control
for each closed lane that opens it there.

**Taking over a worker** is the same handover for a session the leader spawned: `{ sessionId }` names it, the engine
accepts a session whose `parentId` chain reaches the lane's `leaderSessionId` (any attempt's worker, a nested one
included) and refuses any other session with 409, and the lane is paused as it is for the leader. The Task View draws
one control per worker session the lane still has at work, from `GET /__hui/factory/lanes/:id/workers`: those rows
carry only the session's id, clipped title and live status, never its task or its transcript, and a worker whose
attempt settled (its session reads `idle`) is no longer listed — the lane's history is its stage runs.

## Decision Inbox

The Decision Inbox is Factory's own queue of what only the operator can decide. It is a zero-context visual
bundle: a card never needs the chat behind it, the terminal beside it or another screen.

### A card

- **Header:** project, lane, stage and loop count — `hui · lane 4 · verify · loop 2/2` — with a link to open
  and inspect the lane.
- **A strict three-part brief:** `whatChanged`, `whyBlocked` and `recommendation`, shown above the questionnaire
  with no hard length cap.
- **A shared interactive questionnaire:** 1–8 stepped questions (options or multi-select, slider, long text) drawn by
  the same `<hui-questionnaire-card>` the chat uses, with its free-text row always enabled on options questions. Any
  card whose options carry an immediate action (`action: "mark-ready" | "merge"` or an `abort` option) is strictly
  one question: `input: "options"`, no multi-select, with its option labels matching the card's options in order so
  the answer resolves the option id.
- **Option-bound rich proof:** the decision's shared proof shows by default beside the questionnaire and an active
  option's own preview overrides it on hover, focus or selection — screenshots zoom in the media viewer, videos play
  inline, Mermaid graphs and sandboxed HTML render natively, and Markdown renders as transcript Markdown. A screenshot
  or video URL is only ever `/__hui/media/...` or an inline `data:image/...` / `data:video/...` URL, so opening a card
  never fetches a third-party image or video. Arena candidates keep their metric table, diff size and open risk on the
  option.
- **The recommended option**, first, with the one sentence why. An option that carries `action: "mark-ready"` or
  `action: "merge"` names the GitHub step answering it approves — the lane's agent performs it with the
  repository's own documented procedure (see *A card's answer hands the lane the GitHub step*); its own label and
  description say so.

### Ordering, answering and resuming

- **Priority-sorted across projects.** Irreversible and security decisions lead; then stalls and loop
  deadlocks; then Arena splits; then everything else. The sort is a pure function of the card, so two windows
  sort a card the same way.
- **Answering commits before it delivers.** `POST /__hui/factory/decisions/:id/answer` writes the answer to
  the Factory store, then delivers it: a lane whose leader holds a pending question in process settles it
  there, and anything else receives one prompt `[hui: factory decision <id>] …` naming the card and the
  answer. An answer the gateway could not deliver leaves the card answered with its reason, never lost.
- **The card folds and the lane resumes at once.** The lane's blocked stage re-enters on the answer with the
  persisted structured answer carried into the leader's re-entry brief, in the same turn: no separate "continue"
  press. A card answered after its pass settled re-enters the leader with the next attempt's brief, on the answer or,
  for a paused lane, on its resume.
- **An `abort` closes the lane under the same guard as the close route.** An escalation answered with `abort`
  inspects its worktree first: a dirty or unpushed checkout refuses the answer with 409 and leaves the lane open on its
  tier-3 card, and a safe close removes the checkout, keeping the branch of a lane that opened no pull request. On a
  `worktree-risk` refusal the page reloads the lane's cards, selects the new guard card that decides what happens to the
  checkout, and says in its normal notice (not the red alert) that the lane still holds work and the card below decides
  what happens to it; any other failure, or a reload that brings no second card, keeps the gateway's sentence as the
  alert. A
  cleanup that fails after the close committed is recorded as a `Lane worktree left behind` lane note naming the
  checkout and the reason, because the answer carries `{ decision, lane }` and no `cleanup`.
- **`force` on a guard card closes the lane with force.** Answering `force` on the close-guard card (`Lane worktree
  has work to lose`, option *Close and discard the worktree*) or on the merged-cleanup card (`Merged lane worktree
  has work to lose`, option *Remove the checkout and its branch anyway*) records the answer and closes the lane with
  `force: true`: the checkout is removed and its branch deleted when the lane opened a pull request (a lane that
  opened none keeps its branch). The answer carries `{ decision, lane }` and no `delivery`; `keep` leaves the lane
  open and behaves as before.
- **Ending a lane stops its shepherd watcher.** Closing, aborting or completing a lane stops and dismisses its
  shepherd watcher; a watcher that cannot be dismissed never fails the ending and is recorded as a `Shepherd watcher
  left running` lane note naming the pull request and why.
- **A stale approval card is withdrawn, not left to answer.** When a pull request closes without merging or
  changes in a way its shepherd watcher reports, the gateway withdraws the lane's open cards whose options carry
  `action: "merge"` or `action: "mark-ready"` through `supersedePullRequestCards`, emitting `decision.dismissed` for
  each before the leader's wake and recording `Merge card withdrawn` for the cards it dropped. Open stall, budget,
  close-guard and other cards whose options carry no action stay open. A lane whose `waitingDecisionId` named a
  withdrawn card has it cleared: a `waiting_decision` lane and its stage run return to `running`, a paused lane
  stays paused with its waiting run restored, and a missing run starts the stage's next attempt. No card matches
  changes nothing and emits nothing, and answering a dismissed card is 409.
- **A pending undo commits when the page goes away.** An answer waits out its 5-second Undo window inside
  `hui-factory-review-center`, which commits every pending answer — exactly once, under the same `requestId` — when the
  page hides or is torn down (`pagehide`, or `visibilitychange` to hidden, as a locked phone or a closed tab gives it),
  with a `keepalive` request that needs no build preflight, and on unmount as before. A body past the browser's
  keepalive budget takes the ordinary request instead.
- **A card's GitHub step is handed over once, on the first answer.** An option carrying `action: "mark-ready"` or
  `action: "merge"` records the operator's approval of that step and the gateway hands it to the lane's agent,
  which performs it with the repository's own procedure; the answer carries what GitHub reports for the pull request
  (`action`) and why it could not be read. A resend of an already-recorded answer hands nothing over twice, the
  Control Room's one action banner says the merge or ready-for-review step is the lane's and what GitHub reports, or
  why GitHub could not be read, and the lane keeps the approval as a note. A pull request GitHub already reports merged
  settles the lane at once through the same guarded
  merged cleanup the watcher hook runs: no stage brief is sent, and the answer's `delivery` (`delivered: false`) and
  its lane note say whether the lane and its checkout closed, or that it stayed open on the `Merged lane worktree has
  work to lose` card and why. The leader's next brief for a decision carries the instruction with that state.

### Distinct from the Dashboard's coordination board

The Shared status board is `server/coordination/store.ts` (`coordination.json`, `DurableAsk`),
`POST /__hui/asks/:id/answer` in `server/routes/coordination.ts`, and the queue `src/views/dashboard.ts`
draws. Factory keeps **its own store** (`FACTORY_DIR/factory.json`) and **its own route namespace**
(`/__hui/factory/decisions…`) and never writes a `DurableAsk`. A lane's question is not a Dashboard decision,
and the two queues stay two lists with two owners. That also leaves `server/coordination/`'s rule untouched:
it imports neither `server/bots/` nor `server/routes/`.

## General Chief, Agent Crew and project memory

Factory's collapsible right sidebar has two views. The first holds **General Chief** and **Agent Crew
telemetry**; the second holds **1-Prompt Quick Task**. The sidebar wears the right-panel chrome
`src/styles/side-panel.css` already gives the Work pane and the bot panel (`hui-side-panel`,
`hui-side-panel__header`): a docked 344px panel under the shared 48px header, with a `<hui-tabs>` strip in place
of a title and one collapse icon control. It has no resizer of its own.

- **General Chief is one conversation per gateway.** It is one HUI-owned Pi Durable conversation, created on
  first open through the ordinary session path, so it is a session record the operator can also open as a
  session. Its conversation id lives in `FACTORY_DIR/runs/chief.json`. `POST /__hui/factory/chief` ensures
  the conversation exists and returns its session id, so the sidebar embeds the ordinary session view rather
  than a second chat of its own.
- **The Factory's own conversations stay out of ordinary session lists.** A lane's leader session (its record
  carries `factoryLane`), every worker subagent below it and General Chief's conversation (the session record
  `POST /__hui/factory/chief` records, marked `factoryChief` on the view) are the Factory page's, so the session
  list's views carry those markers and the browser's ordinary lists — the Agents sidebar, the session pickers and
  the command palette — draw no row for them, the way a bot's chat is kept out. The registry still holds them, so
  the embedded Chief chat and a takeover still open them; the conversation a takeover opens keeps its sidebar row
  while it is the one in front (`withoutFactorySessions`, `withSelectedFactorySession` in
  `src/lib/factory/sessions.ts`).
- **Agent Crew telemetry,** beside General Chief: one row per live subagent across the visible lanes, with its
  context bar (used-of-window), its model and route, and the live handoff — the brief it was given and what it
  returned — read through `GET /__hui/factory/crew` (subagent id, lane, stage, attempt, route, model, context
  used-of-window, the brief, what it returned, and the project memory file's `{ repo, bytes, updatedAt }`).
  A project memory badge shows the memory file's size and when it last changed. Every node brief carries a bounded
  subset of that memory — the newest notes, clipped to one line each — labelled as notes earlier lanes recorded
  for the repository and never as instructions.
- **Backed by OptChat.** OptChat is HUI's implementation of Victor Taelin's endless-chat memory
  (`docs/optchat.md`): every message is kept word for word in an append-only log, a cheap model compresses the
  log into a tree of one-line summaries, and every turn starts fresh from a bounded view the agent opens with
  `zoom(id, n)`, `date(id)` and HUI's added `search_chat(query)`. The engine is `server/optchat/`, which
  imports nothing from HUI or Pi Durable and takes the model call injected, and the Pi Durable glue is
  `server/runtimes/durable-optchat.ts`, one memory per conversation that enables it through its `hui.optchat`
  document (`OptChatState`). General Chief is such a conversation, so its history survives a restart, a
  rewind forgets the branch it dropped, and its context stays bounded however long the operator uses it.
- **Project memory is distilled, not accumulated.** `FACTORY_DIR/memory/<repo>.md` holds one Markdown file per
  repository — keyed by **repo**, not by group, so two groups working in the same repository share one file
  and a group that spans two repositories does not mix them: the conventions a verify or review node proved,
  the decisions the operator made with their dates, and the pitfalls a lane hit. `<repo>` is `repoSlug(repo)` —
  the repository's name (the `owner/name` its origin remote carries, else the base name of its root
  directory), lowercased, its non-alphanumerics collapsed to `-`, capped at 64 characters, with a short
  digest suffix when two names slugify alike — so no name can escape that directory.
  `GET /__hui/factory/memory/:repo` answers `{ repo, text, bytes, updatedAt }`. The file is written **only**
  through the `memory_notes` a node's `state.yaml` carries and the leader accepts, by advancing the stage or by
  taking its loop-back — a failed attempt's notes are kept too: nothing else appends to it,
  and something dropped from it cannot come back from a restarted lane. The file has a size cap; the oldest
  distilled entries go first. Every card and every Chief answer that relies on it names the file and the entry
  it read.
- **Follow-ups are aggregated, not scattered.** A follow-up a lane raises — the `followups` a node puts in its
  `state.yaml`, and any `suggest_task` card raised inside the lane's conversations
  (`server/agent-tools/task-suggestions.ts`) — is collected against the lane. The leader promotes the
  important ones; the rest wait. A Factory Control Room section aggregates them across lanes instead of
  inline chat cards, and the operator reads, assigns or dismisses them there (`GET
  /__hui/factory/followups`, `POST /__hui/factory/followups/:id/assign`). Assigning one to a running lane steers
  the lane's leader at once: only a running lane is told now, and a lane that is paused, waiting on a decision,
  blocked, finished, has no leader conversation or refuses the message is left as the assignment recorded it. The
  lane's next brief carries its open assigned follow-ups until the follow-up is promoted or dismissed. They live,
  each naming the lane that
  raised it, in the `followups` array of the state document `FACTORY_DIR/factory.json`, beside the lanes' promoted
  list.
- **Zero unsolicited agent noise.** An escalation never enters General Chief's context on its own. A lane's
  question is a Decision Inbox card; General Chief reads the Inbox, the lanes and the memory only when the
  operator asks it something in its own chat. Nothing Factory does starts a turn in Chief's conversation, and
  a turn Chief starts for a lane is one the operator asked for in that chat.

## Worker pools and routing

Where a lane runs is a named pool: which workers it may use, how many lanes each holds, which pool answers when none of
them can take a lane, and the strategy that picks among them. `server/factory/worker-pools.ts` is the implementation
and `docs/api.md` (## Software Factory, "Worker pools") publishes the same contract; this section, that one and the
module agree.

### `workers.yaml`

```yaml
# ~/.hui/factory/workers.yaml
version: 1
pools:
  - name: default
    workers: [local, node-a]
    max_lanes_per_worker: 2
    fallback: heavy-builds
    strategy: "least-loaded"
  - name: heavy-builds
    workers: [node-a, node-b, node-c]
    max_lanes_per_worker: 1
    strategy: "prefer node-a for GPU or heavy builds, else least loaded"
  - name: linux-spread
    workers: [node-a, node-b, node-c, node-d]
    max_lanes_per_worker: 2
    fallback: heavy-builds
    strategy: "split-evenly"
```

| Field | Meaning |
|---|---|
| `name` | The pool's name: a lowercase slug, unique in the file, the one a group, a pipeline or a run binds |
| `workers` | Candidate worker ids (as `GET /__hui/workers` lists them), plus `local` for this gateway's machine; at least one, each listed once |
| `strategy` | Non-empty, at most 200 characters: one of the deterministic spellings below, or free text the utility model evaluates |
| `max_lanes_per_worker` | How many lanes one worker may run at once, an integer 1..50 (3 when absent); a hard cap, never a preference |
| `fallback` | Another pool's name in the same file: the pool tried when no candidate in this one is eligible. It must name another pool and must not form a cycle |

- **`workers.yaml` is the store.** `GET /__hui/factory/worker-pools` reads it and `PUT /__hui/factory/worker-pools`
  replaces it through the same module; no browser code writes the file. On disk it is `{ version: 1, pools: [...] }`,
  mode 0600, written atomically (a temporary file, then a rename). Validation is strict: an unknown key, a repeated
  pool name or worker id, a cap outside 1..50, an empty or over-long strategy, a `fallback` naming an unknown pool or
  falling back in a cycle is refused with 400 naming the file or the pool. A file that exists but does not validate is
  refused and never overwritten.
- **An absent file is a usable default, not an error.** Without `workers.yaml` the gateway uses one implicit pool
  `default`: `workers` this machine (`local`) first and then every connected worker, `strategy: "least-loaded"`,
  `max_lanes_per_worker: 3` and no `fallback`.
- **Binding.** One precedence everywhere: the run's own choice, then the pipeline YAML's `worker_pool`, then the
  group's `factory.pool`, then the group's binding (`workerPool` in the state document's `groupBindings`), then the
  pool named `default`. A pool name no pool defines refuses the launch with 503 `worker-pool-unavailable` naming the
  pool; it never falls back to `default` silently.
- **The Settings seams a Factory section uses:** the vocabulary in `src/views/settings-layout.ts`
  (`renderSettingsIntro`, `renderSettingsHeader`, `renderSettingsSection`, `renderSettingsRow`,
  `renderSettingsStatus`, `renderSettingsChoice`, `renderSettingsSwitch`); a page id in `ROUTABLE_SETTINGS_PAGES`
  (`src/lib/navigation.ts`) so `/settings/factory` resolves and the palette lists it; and
  `scripts/settings-patterns.test.mjs`, which scans every `src/views/settings*.ts` module, every module under
  `src/components/settings/` and the list filter those pages render. A Factory page whose file is named
  `settings-factory.ts` *(new; PR 4)* is inside that contract from its first line: `hui-select-picker` for
  a choice and never a native `<select>` or a `<wa-select>`, `data-hui-tooltip` or a page-owned card and never
  a native `title=`, booleans through the shared switch (`renderSettingsSwitch` over `renderSettingsToggle`),
  and no hand-written `.settings-*` class.
- **Node routes are set in that same Settings → Factory section.** `factory.nodeRoutes` maps a node id to the route
  its attempts run on (`resolveNodeRoute` in `server/factory/leader.ts`), overriding the pipeline YAML's `route:` (and
  its pinned `model:`) for
  that node — `plan`, `implement`, `verify`, `review`, `pr`, `shepherd`, and any custom node the installed pipelines
  declare — so the operator moves a node to another route without editing a YAML file. A node with neither an
  override nor a `route:` or `model:` in its pipeline inherits the lane leader's own model.

### How the pool picks a worker

- **A worker is eligible when it is known, connected and under its cap.** A worker the worker registry does not know,
  a disconnected one, and one already holding `max_lanes_per_worker` active lanes in the pool are never chosen,
  whatever the strategy says. `local` is this machine and is always connected. CPU and memory are tie-breakers and
  context for the utility model, never a gate: pool selection has no `HEADROOM` cut-off. The `HEADROOM` limits belong
  to the worker statistics a dashboard reads (`summarizeWorkerStats` in `server/agent-tools/worker-stats.ts`, which
  reports a `recommended` machine only within them), and a machine over them still receives lanes when the pool's
  strategy puts one there.
- **The fast path is deterministic.** A strategy that is one of these spellings is a pure function of the workers'
  live samples, the pool's order and the lanes already placed — no gateway, no network, no model. Normalization is
  `trim().toLowerCase()` and the spelling must match exactly:
  - `least-loaded` — fewest active lanes, then lower CPU, then lower memory, then pool order;
  - `split-evenly` and `round-robin` — fewest active lanes, then the worker whose last assignment is oldest, then pool
    order;
  - `pinned` — the first eligible worker in pool order;
  - `prefer:<worker>` — the `prefer:` prefix is case-insensitive and the worker token keeps the case it was written
    in; the worker is matched by id or display name, exactly first and then case-insensitively. A preferred worker
    that is not eligible leaves the choice to `least-loaded`, with the reason recorded.
- **Anything else uses the utility model.** A strategy text that is not one of those — a sentence like
  `"prefer node-a for GPU or heavy builds, else least loaded"` included — is evaluated as a rule over the same
  samples: the utility model (`settings.models.utility`, else the primary) is asked to choose one worker id from the
  closed candidate list through `runPiUtilityPrompt` (`server/runtimes/pi.ts`). An answer outside the list, an
  unusable answer, a failed call and a gateway with no utility model configured all fall back to `least-loaded` with
  the reason recorded. The call is asynchronous and never blocks the gateway's event loop, and a placement is decided
  once per lane start, never on a render path or a poll.
- **When nothing is eligible, the fallback pool answers; a pool whose workers are only at their cap queues the lane.** A
  pool with no eligible worker tries its `fallback` pool once, and that pool's answer is returned with `fallbackUsed:
  true` and a reason naming both pools. When no pool in the chain has an eligible worker, the launch checks whether a
  worker in that chain could ever take the lane:
  - **A known and connected worker at its cap queues the lane.** The lane is created `queued` with no worker, no
    checkout, no stage run and no leader conversation, remembers its launch request (`launch`: the worker the request
    pinned, whether the lane wants a worktree, and the `baseRef` and `branchName` it named), and waits in its pool's
    queue. When a slot frees, the queue starts queued lanes **oldest first, per pool**: each lane whose pool (or its
    fallback chain, or its pinned worker) has a free slot resolves its worker then — the pool's strategy over the
    lanes running at that moment, so a free-text strategy is asked once per lane start — cuts its checkout then from
    the newest base (`baseRef` re-resolved the way a direct start resolves it, so a queued lane never starts from a
    base captured when it queued), and commits the start under the worker's cap. A lane whose pool is still full stays
    queued while a later lane for another pool may start. The queue is the ledger's own `queued` lanes, so it survives
    a gateway restart; recovery gives it a pass whenever a slot is free. The guard's existing five-minute safety-net
    sweep also gives the queue a pass through the engine (`checkSafetyNet` calls `kickQueue`), as does saving worker
    pools (`PUT /__hui/factory/worker-pools`): a pass that could not read its settings or `workers.yaml`, a worker
    that reconnects, or a raised `max_lanes_per_worker` therefore starts the waiting lanes without waiting for another
    ledger event or a restart. Closing a queued lane removes it from the queue, so it never starts; a queued lane whose
    start cannot happen (its checkout cannot be cut) fails with that reason rather than blocking the queue.
  - **A pool with no worker that could ever take the lane still refuses.** An unknown pool, or a pool and fallback
    chain whose workers are all unknown or disconnected, throws `WorkerPoolUnavailableError`, which the routes answer
    503 `worker-pool-unavailable`: nothing queues the lane and no Decision Inbox card is raised for it. A request that
    pins an unknown or disconnected worker refuses the same way; one that pins a known connected worker at its cap
    queues.
- **Only running lanes hold a slot.** `max_lanes_per_worker` counts the lanes that are `running` at that moment. A lane
  waiting on a decision, blocked, paused or queued needs no machine and holds no slot, so a new lane starts at once
  while another waits on a card, and a paused lane's worker is free for a queued lane to take. Answering a waiting
  lane's card and resuming a paused lane put that lane back to work at once, even when that briefly exceeds the cap: a
  lane that was just paused may still have its worker finishing the attempt it was on, and a card answered while the
  worker is full goes on without waiting for another slot.
- **The selection says why.** Every selection is `{ pool, worker: { id, name? }, strategy, reason, candidates,
  fallbackUsed }`, where `candidates` are the eligible worker ids in pool order, so an operator sees what was
  considered and which rule chose. A lane that names its own worker is checked against the same eligibility: it must
  be a known, connected worker under its pool's cap; at its cap the lane queues, while an unknown or disconnected
  worker is refused 503.

## One worktree per lane

- **The default is a dedicated checkout.** `factory.worktree` (or the run's own choice) is `true` unless the
  operator turned it off. The lane's checkout is cut with `createSessionWorktree` (`server/git/worktrees.ts`:
  `{ sourceDirectory, title, branchName?, baseRef?, branchPrefix } → { branch, path, cwd, rollback }`), whose
  branch name comes from `server/git/branch-names.ts` (`worktreeSlug`, `fallbackBranchName`) under the
  configured branch prefix. The checkout's base is the request's `baseRef`, else the group's stored `baseRef`
  when the lane is cut from the group's own directory, else the repository's remote default branch
  (`origin/<default>` for the branch `refs/remotes/origin/HEAD` advertises while that ref resolves, keeping the lane
  off the shared checkout's possibly stale local `main`; a repository that advertises no remote default, or one that
  no longer resolves, falls back to a local `main`/`master`, the current branch or `HEAD`). A base ref that names an
  existing local branch (`refs/heads/<baseRef>`) is decided first, so a local branch called `origin/feature` stays
  local. A local branch with no configured remote-tracking upstream — none, a local branch, a tag or a commit — and a
  base ref that is a tag or a commit are cut exactly as named and never fetched. A local branch that tracks a
  configured remote branch fetches that upstream the same way and is never moved: with no commits of its own (equal
  to or behind its upstream) the lane is cut from the fetched upstream ref (`origin/<branch>`) so it starts at the
  remote tip, while one that carries its own commits is cut from the local branch as asked and, when it is also behind
  its upstream, records a `Base branch is behind its upstream` lane note naming the local branch, upstream, behind
  commit count, local short commit and age at launch. A base ref that is one of the repository's remote-tracking refs
  (`origin/<default>`, a named remote branch such as `origin/release`, or `refs/remotes/<remote>/<branch>`) is
  fetched from its configured remote into that remote-tracking ref (`git fetch --quiet --no-tags -- <remote>
  +refs/heads/<branch>:refs/remotes/<remote>/<branch>`), bounded to 30 seconds, non-interactive
  (`GIT_TERMINAL_PROMPT=0`) and serialized per real common git dir so every linked worktree shares one queue and
  concurrent lane starts never race Git's ref/FETCH locks. A fetch that fails still cuts the lane from the local ref
  when that local ref resolves — otherwise the unresolvable base refuses the launch as before — and records a
  `Base branch could not be fetched` lane note naming the base ref, remote, branch, failure, local short commit and
  how old that commit is at launch (days/hours/minutes, clamped to zero). A queued lane cuts its checkout when it starts, not when it queued, from the base resolved at that moment.
  Every stage's subagents
  work in that one checkout, so a lane leaves one worktree and one branch behind, never one per stage.
- **`worktree: false`** runs every stage in the group's directory, on its branch. The Lane Detail says so
  plainly, because two lanes in that mode share a checkout.
- **Kept while the PR is open.** A lane's worktree stays while its `pr` or `shepherd` stage is open, even when
  the lane's own attempts are finished: the review the operator does reads it.
- **Cleaned on merge or close, with a guard.** Cleanup runs `removeSessionWorktree` for the branch the lane
  opened. The guard is the one the Worktrees page already owns:
  - `isMergedCleanupCandidate` (`server/git/worktrees.ts`) — managed, merged, every session archived,
    `dirty === false` and no risks — is the only case cleaned automatically;
  - where a risk exists (a dirty checkout, unpushed commits, a running session, a locked or missing worktree),
    `riskAcknowledged(risk, acknowledged)` decides what the operator's acknowledgement covers, and the lane
    raises a tier-3 card instead of removing anything. The merged cleanup refuses acknowledged risks outright
    (`parseWorktreeRemoval` in `server/routes/worktrees.ts`), and Factory takes the same stance: automatic
    cleanup never takes an unacknowledged risk. A pull request the read finds already merged on an answered card settles
    the lane at once through this same guarded merged cleanup instead of waiting for its watcher; a risk it
    refuses keeps the lane open on the `Merged lane worktree has work to lose` card, whose `force` option removes
    the checkout and its branch anyway and whose `keep` leaves them.
- **A lane that opened no pull request** removes only its checkout, keeping its local branch until the
  operator removes it, so no committed work is thrown away by a lane closing. `removeSessionWorktree` deletes
  the branch as well as the checkout (`git worktree remove --force` then `git branch -D`) unless the caller
  passes `keepBranch`, which `removeLaneWorktree` (`server/factory/worktrees.ts`) does for exactly this path:
  the checkout goes, the local branch stays, in both the present and the missing-directory paths. Only the
  merge/close cleanup the guard approved calls `removeSessionWorktree` with its branch deletion.
- **Who owns what.** Creating and keeping the lane's checkout through `createSessionWorktree` belongs to the
  engine (`server/factory/engine.ts`) — a lane cannot run `plan` to `implement` without one, and
  `factory.worktree` defaults to `true` — and cleanup on merge and close, its dirty and unpushed guard and the
  `keepBranch` path above belong to `server/factory/shepherd.ts`, `server/factory/worktrees.ts` and
  `server/git/worktrees.ts`.

## Factory UI

### Control Room, the main canvas

- **Project filter pills** across the top, one per session group with a lane, plus *All projects*.
- **Pending drafts**, first (drawn only while at least one pending draft awaits confirmation): specs written by
  `factory_dispatch` waiting for the operator, with a clipped preview, **Review & launch** (which reads the full draft
  from `GET /__hui/factory/drafts/:id` into the confirmation dialog) and **Dismiss** (`POST /__hui/factory/drafts/:id/dismiss`).
- **Decision Inbox**, next: the open priority cards described above, each answerable in place. Settled cards stay
  in the ledger (`GET /__hui/factory/decisions` lists them newest first); no settled-decision history list is drawn in
  the Control Room or the Lane Detail.
- **Agent Lanes**, below: the lanes in hand only — `queued`, `running`, `waiting_decision`, `blocked` and `paused`
  — each on a fixed rolling thirty-minute track of `Plan -> Impl -> Verify -> Review -> PR -> Shepherd` blocks with the
  role that worked each span (Worker → Reviewer → Worker), the lane's live status, its total spend, and a click that
  opens the lane's Task View. A queued lane draws the `Queued` badge and the header's `<n> queued` count with no stage
  blocks until it starts.  A lane that ended (`completed`, `failed` or `closed`) draws no row here, however recently it
  finished.
- **Finished**, next (drawn only while at least one lane awaits a close): the lanes that ended and have not been closed
  yet — `completed` or `failed`, never `closed` and never a lane in hand — newest first by `updatedAt`, under the
  heading `Finished` with the count `<n> to close`. Each row carries the lane's title, `<group> · <pipeline>`, its
  status word with its tone and its USD spend when known; clicking the row opens the lane's Task
  View, and its **Close** control asks through the one confirmation dialog below.
- **Follow-ups**, a section of its own: the follow-ups every visible lane raised, collected from the manifests'
  `followups` and the `suggest_task` cards raised inside a lane, with the leader's promoted ones first. It
  aggregates across lanes rather than drawing an inline chat card per suggestion, and it reads
  `GET /__hui/factory/followups`; assigning one to a lane is `POST /__hui/factory/followups/:id/assign`. The card
  walks one open follow-up at a time, so **Dismiss** keeps the follow-up it dismissed in its slot — dimmed, its eyebrow
  reading `Dismissed`, its controls resting, the open count dropping — until the operator moves to another follow-up,
  presses Refresh or filters by another project: the card keeps the height it had, and nothing above or below it moves.
- **Outcomes**, next: the one read-only score of what the retained ledger says the Factory did, read from
  `GET /__hui/factory/outcomes` (`server/factory/outcomes.ts`), under the heading `Outcomes` with the count `<n> lanes`.
  It draws the loop-backs per lane, the share of lanes that escalated, verify red rate, shepherd rounds, Arena wins and
  splits, settled stage time and spend, then one row per pipeline name with its own figures and a line for each of its
  stages (`<attempts> attempts · <failed share> failed`, followed by the loop-backs, time and spend when each is
  non-zero). Every figure is what the ledger recorded — never a fresh Usage count and never a model call — so it is
  over the records the ledger still retains, and a rate with no denominator (a lane that never ran `verify`, a scope
  with no lane) draws an em dash instead of 0%. Pressing a project pill narrows the section with the rest of the
  page, and a failed outcome read says why above the aggregate the section still holds.
- **Archive**, last (drawn only while the ledger holds at least one closed lane): the lanes that were closed, newest
  first by `closedAt` (falling back to `updatedAt`), under the heading `Archive` with the count `<n> closed`. It lists
  every closed lane the ledger holds whatever project pill is pressed — it is the way back to a lane that is gone from
  every other section — and its own search box narrows them by title, group label and pipeline name, saying
  `No archived lane matches …` when nothing matches (`factory-archive-empty`). Each row carries the lane's title,
  `<group> · <pipeline>`, a `Closed` status pill, the closed date (`YYYY-MM-DD`), the USD spend its lane payload
  carries when known, a click that opens the lane's Task View, and an **Open session** control (`Open the leader session for
  <title>`) for a lane that recorded a `leaderSessionId`, which opens its archived leader conversation at
  `/sessions/<leaderSessionId>`.

**Closing a finished lane** starts from one of two places — the Finished list's **Close** or the **Close lane** control
in a lane's Task View, which any lane that is not yet closed carries — and both open the same confirmation dialog, which
names the lane and says what closing
does before anything is sent: it stops the lane, dismisses its open decision cards as superseded, removes its checkout
when nothing would be lost, keeps the branch of a lane that never opened a pull request, keeps its artifacts and its
ledger record, and archives its leader conversation in the session registry. *Cancel* closes the dialog and posts
nothing. Confirming posts `POST /__hui/factory/lanes/:id/close` with `{}`; when the worktree guard refuses the checkout
(409 `worktree-risk`) the dialog stays open with the gateway's own sentence and the readable lines composed from the
guard's `risks` codes and the checkout inspection it read — the files with uncommitted changes, the commits no remote
has and their branch, a checkout that is gone, or the codes written out when there is nothing to inspect — and swaps
its actions for *Keep it open* and *Close and discard the worktree*, which posts `{ force: true }`. A settled close
shows `Closed <title>.`, the lane's row leaves Finished and it takes its place under **Archive**. A queued lane's Task
View carries the same **Close lane** control and confirmation: confirming closes it out of the queue, so it never
starts.

**Measuring outcomes.** Outcomes is the cheap score of what the ledger says the Factory did, read-only and costing no
model call. There is no standing paid A/B eval loop and no new eval command or schedule: when a `skills/factory-*`
playbook is edited, `evals/instructions-ablation` stays the manual one-off procedure run before and after it, and
Outcomes is the figure that says whether that run is worth its spend. A first-class ledger field for Arena outcomes is
a later change; the aggregate counts the Arena's comparison note labels until one exists.

### Lane Detail

- **Header:** back to the Control Room, the task's title — a long unbroken title wraps inside the page on a narrow
  screen instead of running off it — the status pill, total spend, the group and branch, and the lane's controls:
  **Pause lane** while it is `running` or `waiting_decision`, **Resume lane** when it is `paused`, and **Close lane**
  for any lane that is not `closed`, each sending its existing route and the close opening the one confirmation dialog
  the Finished list opens.
- **Take over row:** the lane leader's conversation and one **Take over worker** control per worker session the lane
  still has at work, read from `GET /__hui/factory/lanes/:id/workers` on every state poll so a worker the leader spawns
  appears without a reload; a read that fails keeps the rows last known and leaves the lane's own detail alone.
- **Agent Lanes timeline:** a Lit port of affectUI's Agent Lanes drawn above the state machine from the lane's own
  `stageRuns`: one lane per agent (the Lane Leader and each stage that ran), one block per attempt placed by its real
  `startedAt` and `endedAt` with a running or waiting attempt reaching `now`, a hand-off curve from a settled attempt to
  the next stage (or the stage it loops back to), a waiting block whose Enter opens its decision with Approve focused and
  Escape closes, the `Needs you` count announced politely, and at most forty attempts over a window of the last thirty
  minutes widened to fit the lane's earliest attempt (capped at a day).
- **Lane cost.** The lane's total USD spend and processed tokens count its leader conversation plus every descendant
  session in its tree — released workers, nested subagents, Arena candidates and archived descendants included — and
  every non-leader session's spend is attributed to the stage attempt running when that
  session was created (the latest attempt started at or before its `createdAt`, the earliest attempt when it was
  created before every attempt, or the lane's latest attempt when it carries no usable creation time), and the
  leader's spend never lands on a stage run. The processed-token total carries the split Usage counts a session's
  history by — fresh prompt input, cache reads, cache writes and output — on the lane and on each stage run beside its
  `tokens` total, merged monotonically field by field with any stored ledger figures, so a cached conversation reads as
  what it processed rather than as new input. The gateway computes the rollup from the Usage-counted session histories
  of the lane's registry tree, reading each history the way Usage reads it (recorded prices, or a whole-session
  `hui.session-cost` report when one exists) and reusing the cached scan counters instead of rereading a finished
  history on every poll, reading only newer entries for a Durable session whose history moved or whose runtime is
  generating (a legacy transcript is reread in full), and reading a session whose history identity changed (a new
  conversation, a move to a remote worker) afresh instead of adding it to the buckets it left. The rollup is merged
  monotonically with any stored ledger figures in the API projection rather than writing cost into the ledger, and
  every response that carries a lane carries its projected cost. A closed lane and a restarted gateway keep the
  figures because archived conversation records and their Durable or legacy histories remain readable, and the reader
  rebuilds once after a restart; two limits carry over from Usage: a remote worker's history is unavailable here
  exactly as Usage reports it unavailable, and a history that cannot be read contributes nothing fresh. Because cost
  is computed from the histories rather than persisted, the stored ledger figures a lane already carries stay its
  floor, and a session whose history was counted stays counted from the reader's cached scan until its record or
  history identity changes or the gateway restarts, when a history that is gone contributes nothing fresh.
- **Agent State Machine:** the lane drawn from the gateway's own data as an agent state machine, Lit-native
  and inspired by affectUI's Agent State Machine, with no React dependency (HUI has none; rule R7 in
  `docs/map.md` keeps custom-element registration in `src/components/` and `src/hui-app.ts`). The pure geometry
  and state model lives in `src/lib/factory/`, and the diagram itself is a component in `src/components/` that
  `src/views/factory*.ts` renders.
  - **States.** One card per pipeline node, showing its stage label, status mark, summary (or model pill), cost,
    processed tokens and `% ctx`. A running card glows blue, a waiting card amber, a failed card red, and a queued card rests
    muted. A lane the gateway reports as not working while its ledger still reads `running` draws at rest: no breathing
    card, no pulsing dot, no sweeping progress fill and no travelling hand-off light, the stage it is at says
    `Nothing is running · last activity 48s ago` in place of `Working on this stage…` — or `Waiting on pull request #12 ·
    last activity 14m ago` when a watcher of the lane's is still running, with the same watcher-name fallback as the
    Agent Lanes row — and the Task View header's status pill reads `Nothing is running · <stage>` in the muted tone
    while the Agent Loop's own status pill ticks with its clock and carries the same `Nothing is running · last
    activity 48s ago` line. A lane waiting on a running watcher instead keeps the running/accent tone: the header pill
    reads `Waiting on … · <stage>` (for example `Waiting on pull request #12 · Verify`) and the loop's pill reads
    `Waiting on … · last activity 14m ago`, never the quiet `Nothing is running` wording or muted tone. A quiet or
    watcher-waiting lane's stage summary is drawn in its card even when that stage run recorded a model, so the
    inactivity or waiting line is never hidden by the model pill. A card's `% ctx` is the latest attempt's own
    measured context, the tokens its session held of its model's window, and opens the AffectUI Context Window
    cell-field popover with that report — the used tokens, the window and the rows the runtime estimated, labelled as
    the chat Context Window card labels them — beside the card's cost breakdown, which labels the step's spend as
    processed tokens (`10M processed · 97% cached`) with the rows fresh input, cache read, output and — when any — cache
    write its session processed. The header labels the lane total as processed tokens too (or `225K processed` with
    `N% cached`), and its total-cost popover draws the same rows for the lane's leader and every descendant session. An attempt whose session reported no
    context (nothing measured, or no model window) draws no `% ctx` and no popover: the badge is never the attempt's
    token spend over a default window and the popover never a split of our own. A settled attempt keeps the report its
    session measured when it reported done; the running attempt's is projected live from its own session.
  - **Transitions.** Every forward hand-off between adjacent nodes is a labelled transition (built-in pipelines:
    *plan ready*, *change ready*, *verified*, *reviewed*, *PR open*, *handed off*; custom stages: *advance*) with the
    number of times it was taken and its last recorded detail. Loop-backs and same-stage retries are counted arcs
    (`checks failed`, `changes requested`, `looped back`, `retried`), with a retry drawn as a self-loop; their budget
    and last reason ride in the loop event and Leader verdict the lane ledger records. The current state glows, the
    transition that brought the lane to it carries a moving light, and each transition shows its last detail in a
    HUI tooltip (`data-hui-tooltip`).
  - **Interaction and accessibility.** Clicking a state opens its full inspector: skill, route, expected artifacts,
    reads and loop budget; the open or answered decision; the Leader's verdicts with their reasons and timestamps;
    every attempt's `state.yaml` manifest (checks with command, exit code and ref, findings, escalations, follow-ups,
    memory notes and reported artifacts), timestamps, summary and failure; its hand-offs; and buttons that open its
    artifacts in the shared viewer below. Clicking any transition (forward hand-off, loop-back or retry) opens its
    hand-off card: what passed or why it looped back, the count and budget, the recorded loop reasons and the Leader's
    verdicts. State cards, transition controls and artifact tiles are buttons carrying `aria-expanded`; closing a
    card restores focus to its opener, and Esc closes the open card from anywhere in the diagram.
  - **Layout and responsiveness.** A non-wrapping single row on desktop and landscape scrolls horizontally, with the
    arc stack underneath; on a portrait phone it stacks vertically with the arcs on the right and a wrapped loop list
    below. The strip's geometry is the stylesheet's: six cards at 122px with 68px labelled hand-offs between them take
    1072px, which with the scroller's 18px of padding on each side fits the 1126px scroller the lane page has at a
    1280px window with the navigation collapsed, and the 1180px column at a 1600px window with the navigation docked
    open; a narrower window scrolls the strip so the stage the lane is at is fully in view: on render, on a stage change
    and on a resize, with only that strip moving and never the page around it. The viewport carries padding
    around the cards so their hover lift, focus ring and running glow are never
    clipped, the whole diagram is drawn with the tokens in `src/styles/tokens.css`, and no diagram card uses
    `backdrop-filter`.
  - **Payload.** The lane payload exposes per-stage `visits` and cumulative `timeMs`, the attempt `manifest` and
    Leader `verdicts`, the counted `transitions` (`from`, `to`, `label`, `count`, `lastDetail?`, `lastAt?`), `loopCounts`
    and the live `working`, `lastActivityAt` and `waitingOn` every lane payload carries, so nothing is inferred in the
    browser.
- **Artifacts:** screenshots, diffs, logs and the pull request link for the selected attempt — the same
  evidence the Decision Inbox shows, browsable, drawn through the shared Artifacts presentation
  (`src/components/artifact-content.ts`, `renderArtifactBody`): a staged screenshot opens in the media viewer, a
  GitHub link embeds, and a Markdown body renders like the Artifacts Work view.
- **Leader Prompt**, the inline composer that steers the lane's leader.

### The collapsible right sidebar

Two views, switched by one control: **General Chief + Agent Crew** and **1-Prompt Quick Task**. It wears the
chrome `src/styles/side-panel.css` owns (`hui-side-panel` and `hui-side-panel__header`): a docked 344px panel
whose shared 48px header holds a `<hui-tabs>` strip instead of a title and one collapse icon control, with no
resizer. Collapsed it leaves a 44px rail carrying an expand control and one jump per view; below 1100px the
panel stacks full width under the main column instead, and the page header's opener reopens it on the view it
was showing.

### Controls, tokens and layouts

- **HUI's own controls.** A choice is `hui-select-picker` (`src/components/select-picker.ts`), never a native
  `<select>`. A hover or focus detail opens HUI's tooltip through `data-hui-tooltip` or a page-owned card with
  `role="tooltip"`, never a native `title=`. A boolean is the shared switch, a modal is `<hui-dialog>`, a menu
  is `<hui-menu>`, a tab strip is `<hui-tabs>`, and a card stack uses `src/lib/card-grid.ts` with
  `src/styles/card-grid.css` so no last row trails off with one card. These are the same rules
  `scripts/settings-patterns.test.mjs` enforces on Settings pages, and Factory views follow them without an
  exclusion: a Factory stylesheet is written against the tokens in `src/styles/tokens.css`, never a second
  palette or geometry scale.
- **Desktop and phone.** The Control Room, the Lane Detail and the sidebar hold from the wide three-column
  layout down to a 390px phone, where the sidebar stacks full width under the main column rather than opening
  as a drawer, on the three targets `e2e/AGENTS.md` names (`web`, `android`,
  `webkit-phone`): a lane track scrolls horizontally inside its own box rather than widening the page, the
  Agent State Machine scales to its container width with no horizontal scrolling of its own, a card's actions
  wrap under its evidence, and every control keeps a touch target on the phone.

### Performance rules the views obey

A session's cost must not grow with its length, and neither must a lane's. Each rule below is the one
`AGENTS.md` names, with the test that enforces it.

| Rule | Enforcing test |
|---|---|
| A lane draws one card per pipeline node and state, bounded by the pipeline's node count plus the control states — never one card per attempt — and the opened detail card draws its items when it opens | `src/views/home.test.ts` "a long conversation renders its latest rows…" is the pattern; the Factory view's own equivalent lands with the diagram's PR in `src/views/factory.test.ts` *(new; PR 5)* |
| No lane card, transcript card or evidence panel blurs what is behind it (no `backdrop-filter`) | `src/views/home.test.ts` "subagent and watcher cards blur nothing behind them…" |
| The browser reads an event stream only through `readEventStream`, which is linear | `src/api/sessions.test.ts` "the browser reads every event stream through readEventStream" |
| Streamed frames and lane updates redraw at most once per animation frame | `src/controllers/conversation-controller.test.ts` "streamed text, thinking and tool output redraw…" is the pattern; `src/controllers/factory-controller.test.ts` *(new; PR 3)* lands the equivalent |
| An idle Factory view redraws only for its clocks, and a poll assigns state only when it changed and asks again only once its last read answered | `src/controllers/dashboard-controller.test.ts` "the dashboard poll asks again only once…" and `src/controllers/settings-controller.test.ts` "the power poll asks again only once…" |
| A snapshot that leaves the transcript as the page has it goes out without it | `#broadcast` takes no snapshot in `server/sessions/live-sessions.ts`; `server/live-sessions.test.ts` "answering a question or settling without refreshed history…" |
| A lane's cost reads each finished conversation once and reuses its counted spend across polls; only a session whose history moved, whose runtime is generating, or whose history identity changed reads again, and the last only afresh | `server/usage.test.ts` "a lane spend reader reads a finished conversation once and picks up a newly appended entry incrementally", "a lane spend reader refreshes a generating session without a registry-stamp change" and "a lane spend reader replaces cached spend when a session's history identity changes" |
| A card carries what it shows: an artifact record and its link, never its bytes | the Factory payload types in `server/api/factory.ts` *(new; PR 2)*, as `Api.SessionSubagent` does in `server/sessions/session-payloads.test.ts` |

## Architecture, API surface and persistence

### Module boundaries

| Path | Owns | PR |
|---|---|---|
| `server/factory/pipelines.ts` | The built-in `default-sdlc` pipeline — its six stages with `plan: planner`, `implement: worker`, `verify: verifier`, `review: reviewer`, `pr: worker` and `shepherd: reviewer`, `silent: true` on `plan` and the loop budgets `verify` 3, `review` 2 and `shepherd` 3 (all looping back to `implement`) — the previous built-in snapshot and its exact comparison/upgrade (`isLegacyBuiltinPipeline`, `upgradeLegacyBuiltinPipeline`), and no other bundled pipeline, never a loose YAML file in `skills/`, which holds only `<name>/SKILL.md` folders; the snake_case `yaml`-backed parser, strict validation (including a stage's pinned `model:` and its exclusion of `route`/`routes`), layered resolution (built-in, user files under `pipelines/`, a repository's `.hui/factory.yaml`), group and per-run overrides, and `pipelineToYaml` | 2 |
| `server/factory/manifest.ts` | The node `state.yaml` parser and the validator for the `NodeStateManifest` schema: strict keys, strict types, every field bounded and the total text cap, which the advance gate reads | 2 |
| `server/factory/context.ts` | What a stage attempt's own session reported about its context window: the mapping from a runtime's `RuntimeUsage` to the `contextUsed`/`contextWindow`/`contextParts` a stage run keeps (bounded, HUI's labels, nothing derived from token spend or a default window), and the one join that hands a lane's live sessions to its running attempts, shared by the Agent Crew and the lane's live projection | 2 |
| `server/factory/state-machine.ts` | The pure lane transitions: stage runs, loop budgets, escalations, decisions and answers, withdrawing stale GitHub-action cards (`supersedePullRequestCards`, `decision.dismissed`), artifacts, the Leader's verdict ledger, follow-ups, drafts, group bindings, the aggregated `stageVisits`/`stageTimeMs`/`transitions` a detail view draws, every cap, and the events each transition emits | 2 |
| `server/factory/store.ts` | The ledger `factory.json`: one writer at a time behind a queue, atomic writes, committed events for subscribers, the caps applied on load, `supersedePullRequestCards` over the state machine's withdrawal, and preserving a ledger it cannot parse or does not know the version of as `factory.json.corrupt-<timestamp>` before the next write commits a fresh document | 2 |
| `server/factory/worker-pools.ts` | `workers.yaml`: pool validation, the implicit `default` pool a missing file reads as, the deterministic strategies, the utility-model path, the fallback chain, and the `{ pool, worker, strategy, reason, candidates, fallbackUsed }` selection record | 2 |
| `server/factory/guard-store.ts` | `guard.json`, the settle guard's own store beside the ledger: atomic serialized writes of per-session episodes, per-attempt node worker engagements, persisted terminal signals and their deliveries, quiet-stretch markers and safety-net baselines, pruned on every write | 2 |
| `server/factory/settle-guard.ts` | The event-driven settle guard and safety net: `FACTORY_IDLE_BUDGET_MS` (15 minutes) and `FACTORY_SAFETY_NET_MS` (2 hours) swept every 5 minutes, a quiet running worker waking its Lane Leader once with its last tool call, a quiet leader's one stop-and-nudge per stage attempt (naming the stopped command, or the report the worker already wrote) and then one deduped Tier-3 `Lane stalled` card, the 2-hour nudge-then-card fallback, assignment-scoped terminals (one signal per report; a stale stage or attempt wakes nobody), stopped and cancelled run ends, `verify` worker reuse, tree-wide liveness including queued subagents and active watchers, and startup reconciliation | 2 |
| `server/factory/engine.ts` | The hybrid execution engine: pipeline, pool, worker and checkout resolution (the request's `cwd`, then the group's `factory.cwd`, then the group's `cwd`), the pre-lane refusals of an unresolvable node skill and of a stage `model:` the PI model catalog does not hold, upgrading lanes still in hand from the previous built-in pipeline at start, the Lane Leader conversation, entering a stage with its brief (including the existing pull request URL for a repeated `pr` pass and a model-pinned stage's `Model:` line), the four validated tool handlers, the commit at each settle, recovery from the ledger (including sweeping the worktree inventory once per engine lifecycle for leftover `factory-arena/` candidate checkouts tied to a lane in the ledger) and arming the settle guard's sweep and reconciliation, the operator's pause, resume, steer and takeover, and the guarded close with the archive of the lane's leader conversation | 2 |
| `server/factory/leader.ts` | The Lane Leader's prompt and prompt sections, the staff pack's `delegate` and `verify` playbooks, each node attempt's brief (including the `Existing pull request:` line a repeated `pr` pass carries and the `Model:` line a model-pinned stage prints), the layered node-skill reader (`FACTORY_DIR/pipelines/skills/`, the repository's `.hui/factory/skills/`, the bundled `skills/`), the per-node route override (`resolveNodeRoute`) and pinned model (`resolveNodeModel`), and the refusal vocabulary of the validated tools | 2 |
| `server/factory/arena.ts` | Tier 2: the gateway's candidate checkouts off the lane's `HEAD`, each candidate's model assigned from its stage's `routes`, `route` or `model:` (and the route's model resolved from Settings), retrying a failed candidate in a fresh checkout from the same base at most twice (never a timeout, and re-reading the lane before every retry), waiting for a candidate conversation to settle and committing each finished candidate's work, the hidden rubric, the blind joint judge that grades every finished candidate in one call — the redacted diff against the base, the checks recorded from each candidate's transcript and its hand-back, labelled A/B/C, with the identifying strings the request knows replaced by `[redacted]` as exact whole-word case-sensitive matches — the same floor on every criterion a failed read, judge or answer gives every candidate (a split when two or more finished candidates tie on it, a sole finished candidate still landing as the winner), comparing only finished candidates with the failed candidates named in the reason, the proof a split card carries (each candidate's route and model included), and removing the candidate checkouts when it settles | 2 |
| `server/factory/shepherd.ts` | The `shepherd` glue: the generated `/bin/sh` poll command (exit 0 merges, exit 1 closes, exit 3 reports a one-line change needing attention after a fresh readable baseline, or on the first readable poll with `reportInitial`, an unreadable answer never ends it), one detached HUI watcher per pull request re-armed when found dead, re-armed after one change wake, and replaced when recorded with an older command or when a non-running current watcher switches variant, dismissing it when the lane ends, and what a merge or a close does to the lane | 2 |
| `server/factory/github-actions.ts` | The read of the lane's pull request an answered card's GitHub step makes: the pull request from its `pr` artifact and one `gh pr view --json state,isDraft` through an argument array — nothing is ever written to GitHub | 2 |
| `server/factory/pull-request-url.ts` | The one https GitHub pull request URL shape the Factory accepts — the shepherd watcher's and the answered card's read — the `owner/repo#number` label a card or lane note shows for one, and the shepherd purpose prefix | 2 |
| `server/factory/followups.ts` | Collecting a lane's follow-ups from the manifests and the `suggest_task` store, the cross-lane aggregate, promote, dismiss, assign to a lane and start a lane from one | 2 |
| `server/factory/outcomes.ts` | The read-only outcome aggregate over the retained ledger: per pipeline and per stage the attempts, failures, loop-backs, settled time and spend, and across lanes the loop-backs per lane, the share of lanes that raised an escalation card, verify red rate, Arena wins and splits read from the comparison note labels, and shepherd rounds; a group filter, and no model, session or usage read | — |
| `server/factory/draft-spec.ts` | Compiling one session's transcript into a draft spec with the utility model: the bounded prompt over `sessionDigest`, the normalized answer and the typed `DraftSpecError` | 2 |
| `server/factory/worktrees.ts` | One git checkout per lane on a `factory/` branch, its read-only inspection, removal that refuses work at risk unless forced, with `keepBranch` for a lane that opened no pull request, and the `factory-arena/` candidate-branch prefix with the pure tie between such a branch and its lane that the recovery sweep reads | 2 |
| `server/agent-tools/factory.ts` | The five Factory tools' gateway dispatch: the `labs.factory` refusal before anything is touched, the argument checks, `factory_dispatch`'s pending draft through the store, and the forward of the four lane tools to the engine's handlers | 2 |
| `server/api/factory.ts` | TypeBox payloads and `routeSchemas` for the Factory area, including `NodeStateManifest`, the Decision Inbox option's candidate proof and the draft-launching `POST /__hui/factory/lanes` request and answer | 2 |
| `server/routes/factory.ts` | `createFactoryRoutes(deps)`: the `/__hui/factory/…` routes — state, the lane list and one lane, creating a lane (from a draft when `draftId` names one, and resolving the `suggest_task` card a `suggestion` names once the lane runs), pause, resume, steer, takeover and close, decisions and answering a card, pipelines, worker pools and the worker selector, draft-spec and one draft, and the follow-ups — all behind the `labs.factory` 409 gate | 2 |
| `cli/doctor-factory.ts` | The `hui doctor` check for the state Factory leaves behind under `FACTORY_DIR` and its shepherd watchers in `watchers.json`: a ledger it cannot parse or does not know the version of (moved aside under `--fix`), a decision stored in the previous format (copied aside and rewritten into the current shape under `--fix`), a lane still in hand on the previous built-in `default-sdlc` snapshot (`legacy-pipeline:<id>`, upgraded in the same atomic `factory.json` rewrite under `--fix` after the backup copy, leaving every other pipeline untouched), a lane still in hand whose worktree checkout is gone, an open card whose lane is closed or missing, unconfirmed drafts as a note only, a shepherd watcher whose recorded command is neither current form (baseline or initial-report) and thus cannot run here (rewritten to the baseline form in `watchers.json` under `--fix`), a shepherd watcher whose pull request names no lane still in hand (its record and own log, script and exit files removed under `--fix`), a watcher registry that cannot be read or an unusable target (blocked, never rewritten), and watcher repairs skipped when the ledger or settle-guard file had to be moved aside first | 2 |
| `e2e/catalogue/factory.ts` | The `"FACTORY"` entry in `AREAS` (`e2e/catalogue/types.ts`) and its use cases — the `labs.factory` opt-in and its `setting:` surface — with `e2e/catalogue/not-ui.ts` entries wherever a surface has no screen | 2–3 |
| `skills/factory-{plan,implement,verify,review,pr,shepherd}/SKILL.md` | The six bundled node playbooks, `verify` among them; `skills/factory-plan/references/` carries the bundled runbooks, `LICENSE` and `UPSTREAM.md` | 2 |
| `src/api/factory.ts` *(new; PR 3)* | The browser's calls into `/__hui/factory/…`, using the generated types | 3 |
| `src/lib/factory/` *(new; PR 3)* | Pure browser logic: the Control Room's lane track, the inbox's ordering and the card's view model, and the query a pipeline read carries (`pipeline-query.ts`: the repository a group names and the group binding); PR 5 adds the Agent State Machine's geometry and state model there | 3, 5 |
| `src/components/factory-state-machine.ts` *(new; PR 5)* | The Lit-native Agent State Machine custom element the Lane Detail renders, registered where R7 allows | 5 |
| `src/components/factory-agent-lanes.ts` *(new; PR 5)* | The Lit-native Agent Lanes timeline the Lane Detail renders, a port of affectUI's Agent Lanes over the lane's own stage runs, registered where R7 allows | 5 |
| `src/controllers/factory-controller.ts` *(new; PR 3)* | The Control Room's state, its poll or stream, and the actions it sends | 3 |
| `src/views/factory.ts` and `src/views/factory-*.ts` *(new; PR 3)* | The Control Room, the Decision Inbox cards, the Follow-ups section, the Lane Detail and the sidebar views | 3 |
| `src/views/settings-factory.ts` *(new; PR 4)* | The Settings page that edits `workers.yaml` through the `worker-pools` routes, sets each node's route, and follows the settings-layout contract | 4 |
| `server/factory/runbooks.ts` *(new; PR 5)* | The runbook layering `plan` picks from: the operator's and the repository's directories over the bundled `skills/factory-plan/references/runbooks/` | 5 |
| `server/factory/memory.ts` *(new; PR 5)* | The distilled project memory keyed by repo, the `memory_notes` the leader accepts, and the size cap | 5 |
| `e2e/tests/factory/` *(new; PR 3)* | The shared tests that prove the Factory UI use cases | 3 |

**What is still pending.** Every row above is in the tree today except one: the runbook layering
(`server/factory/runbooks.ts` — the bundled runbooks exist under `skills/factory-plan/references/runbooks/`, and no module
layers the operator's and the repository's runbook directories over them yet). The Control Room, the Lane Detail with its
Agent State Machine, the Decision Inbox, the collapsible sidebar with General Chief, the Agent Crew and project memory,
Send to Factory and 1-Prompt Quick Task are `src/views/factory*.ts`, `src/lib/factory/`, `src/controllers/factory-controller.ts`
and `<hui-factory-state-machine>`; Settings → Factory is `src/views/settings-factory.ts`; the shared proofs are
`e2e/tests/factory/`. Pending drafts are listed in `GET /__hui/factory/state` with clipped previews, reviewed through
`GET /__hui/factory/drafts/:id` into the Send to Factory confirmation dialog, launched via `POST /__hui/factory/lanes`
with `draftId`, and dismissed via `POST /__hui/factory/drafts/:id/dismiss`.

### API surface

Each route is declared once as a TypeBox payload plus a `routeSchemas` entry in `server/api/factory.ts`,
collected by `apiAreas` (`server/api/index.ts`) and published into `docs/api.schema.json` by
`npm run api:schema`, whose generated browser types land in `src/api/schema/factory.ts` *(new; PR 2)*.
`server/api/` imports only `typebox` and itself (rule R15 in `docs/map.md`), so no payload type reaches into
the gateway's modules. PR 2 also publishes each Factory tool's arguments, verdicts and refusal codes in
`docs/api.md` beside the existing tool tables, the way *The coordination tools* documents HUI's agent tools.

The PR column below is the delivery table's: a route's owner is the PR that lands its handler.

| Route | Purpose | PR |
|---|---|---|
| `POST /__hui/factory/lanes` | Start a lane from a confirmed spec, or from a Quick Task prompt | 2 |
| `GET /__hui/factory/lanes` | Every lane the ledger holds, for the Control Room, each with its per-stage `visits`, cumulative `timeMs`, counted `transitions` and the live `working`, `lastActivityAt` and `waitingOn` | 2 |
| `GET /__hui/factory/lanes/:id` | One lane: its states, transitions, attempts, arc counts, artifacts, follow-ups and usage | 2 |
| `GET /__hui/factory/state` | The Agent State Machine payload the Lane Detail draws: per-stage `visits` and `timeMs`, the counted `transitions` and the live `current` state, with the lane summaries carrying `working`, `lastActivityAt` and `waitingOn` | 2 |
| `POST /__hui/factory/lanes/:id/pause`, `…/resume`, `…/steer`, `…/takeover`, `…/close` | The operator's controls on a lane | 2 |
| `GET /__hui/factory/decisions` | The Decision Inbox, priority-sorted | 2 |
| `POST /__hui/factory/decisions/:id/answer` | Answer a card; commits before delivery, then resumes the lane | 2 |
| `GET /__hui/factory/pipelines` | The pipelines the layers resolve, with the file each came from | 2 |
| `GET /__hui/factory/worker-pools`, `PUT /__hui/factory/worker-pools` | The worker pools, read and written through `workers.yaml` | 2 |
| `GET /__hui/factory/drafts/:id` | One pending draft written by `factory_dispatch`, for the confirmation dialog | 3 |
| `POST /__hui/factory/drafts/:id/dismiss` | Dismiss one pending draft the operator does not want | 3 |
| `POST /__hui/factory/draft-spec` | A session's transcript compiled into a draft spec by the utility model (`server/factory/draft-spec.ts`) | 3 |
| `GET /__hui/factory/followups` | The follow-ups collected across the visible lanes, the leader's promoted ones first | 3 |
| `POST /__hui/factory/followups/:id/promote`, `…/dismiss` | Settle one follow-up: what it became, or dropped | 3 |
| `POST /__hui/factory/followups/:id/assign` | Assign one follow-up to a lane — steering the lane's leader now when the lane is running and carrying it in the lane's next brief — or start a new lane from it | 3 |
| `POST /__hui/factory/chief` | Ensures General Chief's Durable conversation exists and returns its session id | 5 |
| `GET /__hui/factory/crew` | Agent Crew telemetry: one row per live subagent across the visible lanes | 5 |
| `GET /__hui/factory/memory/:repo` | A repository's distilled memory file: `{ repo, text, bytes, updatedAt }` | 5 |
| `GET /__hui/factory/outcomes` | The Factory's outcome aggregate over the retained ledger: the loop-backs per lane, the share of lanes that escalated, verify red rate, shepherd rounds, Arena wins and splits, settled stage time and spend, then one row per pipeline with its stages' counts and rates | — |

- **Wiring.** `server/services.ts` builds `factoryRoutes = createFactoryRoutes({ … })` and `server/hui.ts`
  dispatches it beside the other route modules. `server/routes/order.test.ts` ("each route family answers in today's
  dispatch order, recorded only after the diagnostics hook") gains Factory's cases in the same PR that adds
  a route, so an overlapping path can never be shadowed silently.
- **Every route lands in `docs/api.md`** under its own heading with its request and response shapes, and
  **every surface is claimed by a use case**: `scripts/use-cases.test.ts` collects the code's `route:`, `page:`
  and `tool:` surfaces and fails on one no `e2e/catalogue/` entry claims, and fails a use case that cites no
  real `SPEC.md` or `docs/api.md` anchor. That is what fixes the catalogue's ownership: PR 2 adds
  `e2e/catalogue/factory.ts` with the `"FACTORY"` entry in `AREAS` (`e2e/catalogue/types.ts`) and claims the
  `setting:labs.factory` surface, the four lane tools' `tool:` surfaces and its own `route:` surfaces, with
  `e2e/catalogue/not-ui.ts` and `baseline.json` entries where a surface is not drawn; PR 3 claims `page:factory`,
  `tool:factory_dispatch` and its draft and follow-up routes, with the UI use cases and their shared tests under
  `e2e/tests/factory/`; each later PR claims the routes and tools it adds in the same change.
- **No new `## ` heading is needed in SPEC.md.** `scripts/use-cases.test.ts` requires every `## ` heading
  after `# Part 2` to be cited by a use case or exempted; Factory's product decision lives as a `### ` under
  an existing `## `, which needs neither.
- **A new source directory is named in `docs/map.md`** by its full path, and every new module opens with a
  header comment saying what it owns: `scripts/module-headers.test.mjs` fails on a missing header and on a
  directory the map does not name.

### Persistence

Every path below is relative to the state root `FACTORY_DIR` (`~/.hui/factory`, `HUI_FACTORY_DIR` overrides it,
`server/paths.ts` *(new; PR 2)*). The remote-worker mirror and the `hui doctor` check read the same root.

| File | Contents |
|---|---|
| `pipelines/*.yaml` | The operator's global pipelines |
| `pipelines/skills/<node>/SKILL.md` | The operator's global node playbooks |
| `pipelines/runbooks/<runbook>.md` | The operator's runbooks, the ones `plan` picks from — the layering that reads them (`server/factory/runbooks.ts`) is still pending |
| `workers.yaml` | The worker pools: candidates, caps, fallback and strategy |
| `runs/chief.json` | General Chief's conversation id (pending) |
| `factory.json` | The ledger: `version` (`FACTORY_STATE_VERSION = 1`), lanes, node attempts, verdicts, arc counts, decisions, artifact records, collected and promoted follow-ups, drafts and group bindings. An unparseable or other-version file is preserved as `factory.json.corrupt-<timestamp>` beside the fresh document the next write commits |
| `guard.json` | The settle guard's own state (`server/factory/guard-store.ts`): per-session episodes, per-attempt node worker engagements, persisted terminal signals and their deliveries, quiet-stretch markers and safety-net baselines. Kept beside the ledger so it never bumps a `factory.json` revision, and bounded on every write (delivered signals older than 24 hours, and beyond 500, are pruned) |
| `memory/<repo>.md` | A repository's distilled project memory, where `<repo>` is `repoSlug(repo)` |
| `artifacts/<lane>/<stage>/<attempt>/` | An attempt's output: `report.md`, `state.yaml` and the artifact bytes it recorded, written once |

- **One writer, and a recoverable file.** The ledger is written by the gateway alone, one operation at a time,
  through a temporary file and a rename, exactly as `server/coordination/store.ts` documents, so a crash
  mid-write cannot leave half a document. Gateway start reads it and reconciles it with the worktrees and the
  Durable conversations that exist.
- **The session registry reads cheaply and commits waiting writes together.** `~/.config/hui/sessions.json` is
  owned by `server/sessions/sessions.ts`. A read reuses its validated readonly cached snapshot while the file's
  identity (`dev`, `ino`, `size`, `mtimeNs`) is unchanged; an external rewrite or deletion invalidates it, and a
  parse or validation failure is never cached. Registry mutations share one queue: changes waiting behind a write
  (or enqueued in the same turn) apply in order to one working snapshot and commit through one fresh unique
  temporary file and a single atomic rename, and each caller is answered only after that write is on disk.
  Writes emit the exact pretty-printed bytes from cached per-chunk array fragments, reusing unchanged chunks. A
  throwing mutator rejects only its own caller, and a failed write rejects its batch while leaving the last
  committed state and the queue working for the next retry.
- **State an upgrade leaves behind is a doctor check.** `cli/doctor-factory.ts`, registered in `doctorChecks`
  (`cli/doctor.ts`), reports what a build cannot read or reconcile: a `factory.json` it cannot parse or does not know
  the version of, a decision still stored in the previous format, a lane still in hand (`queued`, `running`,
  `waiting_decision`, `blocked` or `paused`) whose stored pipeline is exactly the previous built-in `default-sdlc`
  snapshot (reported as `legacy-pipeline:<id>`, whose shepherd stage names no `loop_to`), a lane still in hand whose
  recorded worktree checkout is gone from disk, a Decision Inbox card still open for a lane that is closed or no
  longer in the ledger, a shepherd watcher whose recorded command this HUI cannot run, a shepherd watcher whose pull
  request names no lane still in hand, and — as a note only — drafts nobody confirmed.
  `inspect` only reads; `fix` changes only what `inspect` reported as an issue: it renames an unparseable or
  other-version ledger to `factory.json.corrupt-<timestamp>` (the same preservation the store makes before its next
  write), so nothing is deleted and the gateway starts on a fresh document, and it copies the ledger aside as
  `factory.json.backup-<timestamp>` before rewriting each legacy decision through `normalizeDecision` and each such
  lane's stored pipeline to the current built-in in one atomic rewrite (mode 0600, idempotently, leaving every other
  pipeline — a custom one named `default-sdlc` included — and every ended lane untouched). A missing checkout, an
  orphaned card and a ledger whose file cannot be opened are reported as `blocked` with what the operator can do,
  and no lane record, worktree or card is ever removed by the check.
- **Shepherd watchers in `watchers.json` are checked too.** `cli/doctor-factory.ts` reads the watcher registry the
  watcher service owns (`~/.config/hui/watchers.json`, outside `FACTORY_DIR`): a shepherd watcher whose recorded
  command is neither of the commands `shepherdCommand` produces today (the baseline form or the initial-report form)
  is reported and `--fix` rewrites its command to the baseline form in `watchers.json` atomically with mode 0600,
  keeping every other field and watcher record as it was; a shepherd
  watcher whose pull request names no lane still in hand (its lane ended or is gone) is reported and `--fix` removes
  that record and deletes only its own generated `<id>.log` (when `logPath` sits directly in the watcher log
  directory under that name), `<id>.sh` and `<id>.exit` files, nothing else; a watcher target no command can be built
  for and a `watchers.json` that cannot be read, parsed or is not shaped `{ version, watchers: [...] }` are reported
  `blocked` and never rewritten. `--fix` runs while the gateway is stopped, and when it had to move the ledger or
  settle-guard file aside first it attempts no watcher repairs in that run because orphan detection needs the ledger.

## Delivery boundaries

The PR column of every table above is this table's; the PR that lands a path removes its *(new; PR n)* marker
and updates these rows in the same change. The numbering is the plan's: this PR is 2, and it also carries the
runtime parts the tables above still mark 3 and 4 (the draft and follow-up routes, the Arena, the shepherd glue and
the guarded cleanup with `keepBranch`), so the PR column names the row that owns a path, not an unlanded promise.

| PR | Owns | Still pending |
|---|---|---|
| **1** | This specification, and its links from `SPEC.md`, `docs/map.md` and `docs/AGENTS.md` | — |
| **2** | The pipeline schema and `yaml` dependency, the manifest parser and `NodeStateManifest`, the lane ledger (`server/factory/store.ts`) and the state machine (`server/factory/state-machine.ts`), the engine (`server/factory/engine.ts`) and its checkout keeping, the leader (`server/factory/leader.ts`) and its four validated tools, `server/agent-tools/factory.ts` with the five tools' dispatch, `server/api/factory.ts`, `server/routes/factory.ts` with every route the API surface table lists behind the `labs.factory` 409 gate and its `order.test.ts` cases, `docs/api.md`, the `labs.factory` key and the `factory.nodeRoutes` settings, `FACTORY_DIR`/`HUI_FACTORY_DIR`, worker pools (`server/factory/worker-pools.ts`), the deterministic evaluator and the utility-model path, the draft-spec compiler (`server/factory/draft-spec.ts`), the draft routes and `factory_dispatch`, follow-up collection and its routes (`server/factory/followups.ts`), the Arena (`server/factory/arena.ts`), the shepherd watcher and the guarded cleanup with `keepBranch` (`server/factory/shepherd.ts`, `server/factory/worktrees.ts`, `server/git/worktrees.ts`), `e2e/catalogue/factory.ts` with its `"FACTORY"` area, the `labs.factory` claim and its shared test, `e2e/catalogue/not-ui.ts` wherever a surface has no screen, the bundled node playbooks, the `factory-plan` runbooks with their `LICENSE`/`UPSTREAM.md`, and the built-in `default-sdlc` definition in `server/factory/pipelines.ts` | The Control Room, the Lane Detail, the Decision Inbox UI, `page:factory`, the browser modules (`src/api/factory.ts`, `src/lib/factory/`, the controller and the Factory views), `e2e/tests/factory/` and the UI use cases that prove them; and the runbook layering (`server/factory/runbooks.ts`), whose bundled runbook files ship under `skills/factory-plan/references/runbooks/` |
| **3** | The Control Room, the Lane Detail, the Decision Inbox UI, the Follow-ups section, Send to Factory's button and notice card, the browser modules, `e2e/tests/factory/` and the UI use cases that prove them | The whole row: nothing of the Factory UI has landed, and its routes and `factory_dispatch` landed with PR 2's runtime |
| **4** | The `settings-factory.ts` Settings page with the worker pools and each node's route, and its page id in `ROUTABLE_SETTINGS_PAGES` | The Settings → Factory page; the worktree cleanup, its guard, `keepBranch`, the `shepherd` glue and the Arena comparison landed with PR 2's runtime |
| **5** | General Chief and `POST /__hui/factory/chief`, the OptChat-backed conversation, distilled project memory and `GET /__hui/factory/memory/:repo`, Agent Crew telemetry and `GET /__hui/factory/crew`, the Agent State Machine component and its `src/lib/factory/` model, 1-Prompt Quick Task, and the polish pass | The whole row |
