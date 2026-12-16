# Software Factory (Preview)

An authoritative product and architecture contract for **Software Factory (Preview)**: an autonomous
`SPEC -> PR` execution workspace in HUI. This document states what Factory is, how its engine, pipeline
format, escalation, inbox, routing and UI behave, and where each piece of code lives. It is a contract, not
a plan: the modules it names are implemented against it, and a change to the behaviour it describes is a
change to this file.

Factory is marked **Preview** in the product. A path, type or constant marked *(new; PR n)* does not exist on
`main` yet: it lands in that PR. The PR that lands one removes its marker and updates the delivery table at
the end of this document in the same change, so the table never drifts from the code. The markers cover
`SessionGroupFactoryDefaults`, `FACTORY_STORE_VERSION`, `FACTORY_IDLE_BUDGET_MS`, the `factory` page id and
every path written beside them; every other path and symbol named here exists on `main` today, except the names
this document introduces — the five Factory tools, `createFactoryRoutes`, `keepBranch`, `labs.factory`,
`leaderSessionId`, `groupSlug` and the pipeline YAML keys — which land with the module that owns them.

## Product boundaries

HUI offers three ways to put an agent to work. They sit side by side, each with its own shape of work.

| Surface | What it is | When the operator reaches for it |
|---|---|---|
| **Sessions** | A lightweight interactive chat: one conversation, one checkout, worktrees, rewind, `/compact`, autonomous mode | Thinking through a change with an agent, in the open |
| **Bots** | Named, persistent agents with routines, triggers, calls and their own OptChat memory | Assisting with the work the operator returns to every day |
| **Software Factory (Preview)** | An autonomous `SPEC -> PR` execution workspace: lanes that run a YAML pipeline of stages to a pull request and shepherd it | Handing a written specification to a pipeline and watching stages advance on evidence |

- **Factory removes nothing.** Staff, the Chief of Staff, the Dashboard, the Shared status board
  (`server/coordination/`, `src/views/dashboard.ts`) and Autonomous mode keep their behaviour and their
  routes. Factory adds a destination, a store, a route namespace and a set of tools; it rewrites none of them.
- **A lane is not a session, a bot or a Dashboard decision.** A lane's stage work runs in subagents Factory
  spawns, and its escalations are Decision Inbox cards. Neither appears in the Dashboard's queue.
- **Preview is a badge, and the opt-in is a Labs key.** The rail entry and the page header carry a `Preview`
  badge. The single switch is `labs.factory`: the `labs` object is declared in `server/api/settings.ts`
  (`Settings`) and held with its defaults in `server/hui-settings.ts` (`DEFAULT_SETTINGS`, `normalizeLabs`),
  where today it holds exactly `denseObservability` and `detailedDebug`. `labs.factory` is **reserved by this
  document** and added by PR 2. It is off by default. Gating a preview behind a Labs key is the precedent
  SPEC.md set in *Bots stay behind an opt-in Labs setting while they are a preview* (2026-10-07) with
  `settings.labs.bots`, an entry SPEC.md marks superseded by *Bots are always on* (2026-10-20): Factory follows
  that precedent for the gate, not the outcome the later entry records.
- **Off means dormant and lossless.** With `labs.factory` off, `/factory` resolves Home and every
  `/__hui/factory/…` route answers 409 naming the setting. Nothing a lane stored is deleted; turning the key
  on restores every lane, decision and artifact as it was.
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
  adds one entry. The rail item draws the `Preview` badge beside its icon, and the item's accessible name is
  "Software Factory, Preview": the rail's existing shape gives each item `aria-label`, `data-hui-tooltip` and
  an `.sr-only` label, so the badge is a visual span and the word lives in the label.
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
`GroupSessionDefaults` (`server/sessions/group-session-defaults.ts`) is what the group lends a session a Chief
of Staff starts. Factory extends that same record with one optional `factory` object:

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

- **Resolution order.** The run's own request beats the pipeline's `pool:`, which beats the group's
  `factory.pool`, which beats the pool named `default`. A pipeline name and a checkout follow the same shape:
  `factory.cwd` beats the group's `cwd`; `worktree` defaults to `true`; `pipeline` defaults to `default-sdlc`;
  `pool` defaults to `default`.
- **A lane never lands in a bot's folder.** A group with neither `cwd` nor `factory.cwd` refuses a lane with
  the sentence `GROUP_PROJECT_MISSING` already carries, as `createSession` and `sessions_spawn` do.
- **The group record keeps its owner.** Factory's fields are written through the session-group routes beside
  the existing defaults and stored in `sessions.json` with them; Factory keeps no second copy of a group.

## The hybrid execution engine

Factory splits judgement from state. The gateway owns everything deterministic and every safety decision; a
lane's leader model owns only what needs a model.

| The gateway owns | The lane leader owns |
|---|---|
| Parsing and validating the pipeline YAML | Reading the spec and choosing which stage runs what |
| Ordered stage transitions, one valid next state at a time | Writing each stage's brief |
| Loop-back budgets (`max_retries`) and their refusal | Judging the evidence a subagent returned |
| The lane, attempt, decision and artifact ledger | Whether the stage passed, failed or needs a decision |
| Recovery of every run across a gateway restart | Escalating a tier-3 decision in the operator's words |
| Worktree creation, keeping and cleanup | Nothing else: no state, no money, no cleanup |
| Stall detection and its one nudge | |

### What the gateway enforces

- **Validation before a lane exists.** Each of these refuses the pipeline, naming the file and the field: an
  unknown top-level key; an unknown node field; an empty stage list; two nodes with the same `id`; a node with
  neither `route` nor `routes`; `loop_to` naming a node that is not earlier in the file (a forward or a
  self arc); `loop_to` without `max_retries`; a `max_retries` that is not an integer of at least 1; an unknown
  `artifacts` kind; and `arena: true` on a node with fewer than two candidates. A node's **candidates** are
  `routes.length × fanout`, or `fanout` when the node uses `route`.
- **Ordered transitions.** Only the lane's current stage may complete, and only forward to the next node or
  back along its own `loop_to` arc. Any other transition is refused, so a confused leader cannot skip `verify`
  or jump a review.
- **Loop budgets.** Every taken arc is counted per lane and recorded in the ledger. At `max_retries` the arc
  is refused; the refusal is what raises the loop-deadlock escalation rather than another attempt.
- **The ledger.** Lanes, stage attempts, arc counts, decisions and artifact records are committed to
  `CONFIG_DIR/factory/lanes.json` before the leader is asked to do anything, so a crash never re-runs a stage
  that already committed.
- **Recovery.** On gateway start, a lane whose leader's Durable conversation has no live run is re-entered
  from the ledger: the attempt that committed is not repeated, and the leader is told what it last recorded.
  The Durable runtime already resumes its own conversations (`docs/api.md`, `## Durable runtime binding`); the
  ledger supplies the lane state the conversation was working on.
- **Stalls.** A lane with no recorded progress for the idle budget — one constant, `FACTORY_IDLE_BUDGET_MS`
  (`server/factory/engine.ts` *(new; PR 2)*), 15 minutes by default — gets one automated nudge into its leader's
  conversation. A lane still without progress after the second budget raises a **`Lane stalled`** card in the
  Decision Inbox, naming the stage, the attempt and what the gateway last saw.

### The thin lane leader

A lane's leader runs in its own Pi Durable conversation (`server/runtimes/durable*.ts`, `docs/api.md`
`## Durable runtime binding`), created through the session path so it has HUI's tools, survives a restart, and
has a transcript the operator can open. It is a **fresh conversation per lane**, not a shared pool: no lane
reads another lane's context.

- **It follows a pstack-style delegation playbook.** The leader plans, delegates and judges; it never
  implements. Each stage spawns a fresh subagent, and a retry spawns a new one rather than resuming the one
  that failed, so a failed attempt's context cannot leak into the attempt that replaces it.
- **It delegates through `sessions_spawn`.** A stage names a `route`, which is a route name from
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
  to a Chief of Staff bot's home, not to an ordinary Durable conversation. `server/factory/leader.ts` *(new;
  PR 2)* reads `delegate`, `verify`, `review`, `ship` and `arena` from that pack root into the leader's prompt
  sections, so the leader follows their methods: the pack's `delegate` for a brief with a named scope and
  evidence, its `verify` for proving a claim, its `ship` for the pull request. They are never added to
  `bundledSkills` or to a session's skill offer.
- **It evaluates evidence, never prose.** `factory_advance` is refused unless the evidence the leader attaches
  is something the gateway can check: an artifact recorded for this attempt, a command's exit status read from
  the subagent's own tool result, or a pull request link read back through the gateway's `gh`. "The tests
  passed" in a subagent's report is not evidence; a recorded log with the command and its exit status is.

### The four validated tools

Every lane state change goes through one of four gateway tools. None of them trusts its caller: the handler
checks that the calling conversation is the lane's leader — the `leaderSessionId` the ledger records for that
lane — before it reads anything else.

| Tool | Arguments | What the gateway does with it |
|---|---|---|
| `factory_advance` | `{ lane, stage, outcome, evidence }` — `outcome` is `"pass"` or `"fail"`; `evidence` is a non-empty array of `{ artifact: artifactId }`, `{ command, exitStatus }` or `{ pullRequest }` | Verifies the stage is current, the outcome is one the stage allows, every `artifacts` kind the stage lists is recorded for this attempt, and the evidence verifies; commits the attempt and opens the next stage |
| `factory_loop_back` | `{ lane, stage, reason, evidence }` — `evidence` is the same reference array | Verifies the `loop_to` arc, counts it, refuses past `max_retries`, commits the return and the new attempt |
| `factory_record_artifact` | `{ lane, stage, kind, label, path \| href \| text }` — `kind` is one of the six YAML artifact kinds (`spec`, `diff`, `log`, `screenshot`, `note`, `pr`), and a `path` must sit inside the lane's checkout (its worktree, or the group's directory when `worktree: false`) | Copies or measures the artifact, records it against the attempt, and refuses a `path` outside the lane's checkout |
| `factory_escalate` | `{ lane, stage, tier, title, question, options, recommendation, evidence }` — `tier` is `2` or `3`; `options` is a non-empty array of `{ id, label, detail?, recommended? }` with exactly one option carrying `recommended: true`; `recommendation` is the one sentence saying why | Validates the tier against the always-escalate rules and raises a Decision Inbox card |

- **Evidence a caller cannot fake.** An `{ artifact: artifactId }` reference names an artifact
  `factory_record_artifact` recorded for this lane and attempt. A `{ command, exitStatus }` reference is read by
  the gateway from the subagent's own tool result, never from what a report says. A `{ pullRequest }` reference
  is a link read back through the gateway's `gh`. An entry the gateway cannot verify refuses the call.
- **Artifacts before acceptance.** Every `artifacts` kind a stage lists must be recorded for the attempt before
  `factory_advance` with `outcome: "pass"` accepts; without them the call is refused and nothing advances.
- **Refusal codes.** The gateway answers a refused call with one of these codes: `unknown_lane`,
  `wrong_caller`, `stale_stage`, `outcome_not_allowed`, `budget_spent`, `evidence_unverified`,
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
  `huiToolDefinitions()` exactly as every other HUI tool does, so they are offered to Durable and PI sessions
  and to a bot's chat by default; a bot's operator turns one off in that bot's own tool list
  (`server/bots/durable-access.ts`), like any other HUI tool. There is no per-lane offer to scope, because the
  safety is in the handlers:
  - `factory_advance`, `factory_loop_back`, `factory_record_artifact` and `factory_escalate` refuse with
    `wrong_caller` unless the calling conversation is the lane's leader — the `leaderSessionId` the ledger
    recorded for that lane.
  - `factory_dispatch` only records a pending draft and never starts a lane; see *`factory_dispatch`, the agent
    tool* below.

## Pipeline topology and the schema

A pipeline is a linear list of ordered stages, failure arcs back to an earlier stage, and optional fan-out
inside a stage. It is agent-only: every node is an agent, and shell work is the agent's.

### The document

```yaml
# ~/.config/hui/factory/pipelines/default-sdlc.yaml
name: default-sdlc
description: Plan, implement, verify, review, open the pull request, then shepherd it.
pool: default
nodes:
  - id: plan
    skill: plan
    route: planner
    silent: true
    artifacts: [spec]
  - id: implement
    skill: implement
    route: worker
    artifacts: [diff]
  - id: verify
    skill: verify
    route: verifier
    loop_to: implement
    max_retries: 2
    artifacts: [diff, log]
  - id: review
    skill: review
    route: reviewer
    loop_to: implement
    max_retries: 1
    artifacts: [note]
  - id: pr
    skill: pr
    route: worker
    artifacts: [pr]
  - id: shepherd
    skill: shepherd
    route: reviewer
```

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Unique node id in the file; the stage name the ledger records and the loop arcs name |
| `skill` | yes | The node's playbook folder under `skills/factory/` *(new; PR 2)*; the leader reads its `SKILL.md` as the stage brief |
| `route` | one of `route`/`routes` | The one route the node's subagent runs on |
| `routes` | one of `route`/`routes` | A fan-out: one fresh subagent per named route, on the same brief |
| `fanout` | no | Candidates per route, an integer of at least 1 (default `1`) |
| `arena` | no | `true` makes the node's candidates competitors judged against a rubric instead of parallel attempts that must all pass |
| `loop_to` | no | The node id a failed attempt returns to |
| `max_retries` | with `loop_to` | How many times the arc may be taken; required whenever `loop_to` is set |
| `artifacts` | no | Artifact kinds the attempt must record before it may advance (`spec`, `diff`, `log`, `screenshot`, `note`, `pr`) |
| `silent` | no | An internal stage: it runs and records, and the lane track folds it into its neighbour rather than drawing its own step |

- **Agent-only nodes.** There is no shell node, no test node type and no CI node. A node that must run tests,
  read a CI status or watch a pull request does it inside its `SKILL.md`: the subagent runs the command in the
  lane's worktree through the terminal tool it already has, and records the command and its exit status as a
  `log` artifact. This keeps the YAML a plan a model can follow and keeps every side effect inside a session
  the operator can open.
- **Arc shape.** The forward chain is the document order of `nodes`. A failure arc is `loop_to`: an attempt
  that fails in a node with `loop_to` returns to that node, and the arc's count is per lane. A node with no
  `loop_to` and a failed attempt escalates instead of returning.

### Layered resolution

`CONFIG_DIR` (`server/paths.ts`) follows XDG — `$XDG_CONFIG_HOME/hui`, `~/.config/hui` by default — and
`HUI_CONFIG_DIR` replaces it, so `~/.config/hui/factory/` is `CONFIG_DIR/factory/`.

| Layer | Location | Wins when |
|---|---|---|
| Repo-local pipeline | `.hui/factory.yaml` at the lane's repo root, one pipeline document named by its `name:` field | Its `name:` is the pipeline the run resolved |
| Global pipeline | `CONFIG_DIR/factory/pipelines/<name>.yaml` | The repo's document does not carry that name |
| Built-in | `skills/factory/default-sdlc.yaml` *(new; PR 2)*, shipped with HUI | No layer overrides that name |

- **Binding and override.** A group binds a pipeline name (`factory.pipeline`) and nothing else; a repo carries
  one pipeline document of its own; a run may name any pipeline the layers resolve. The repo's document replaces
  the global or built-in pipeline of the same name wholesale — a repo that changes the node list writes the full
  document, because there is no partial node merge across files. Resolution names the file it chose, which is
  recorded in the ledger with the resolved pipeline's digest, so editing a YAML file never changes what a
  running lane was launched on.
- **Node playbooks layer by name.** A node's `skill` resolves through the skill layering:
  `CONFIG_DIR/factory/skills/<skill>/SKILL.md`, then `.hui/factory/skills/<skill>/SKILL.md`, then the built-in
  `skills/factory/<skill>/SKILL.md` *(new; PR 2)*. The first two are files the operator keeps, in `CONFIG_DIR`
  and in the project's own repository, so a repo replaces one node's brief by naming its own skill folder
  without rewriting the pipeline.
- **A malformed file refuses at launch** with the file and the field, and never falls back to a default.

### Built-in `default-sdlc`

| Node | Route | Arc | Role |
|---|---|---|---|
| `plan` | `planner` | — | Silent internal stage: reads the spec, writes the plan and the acceptance evidence into a `spec` artifact |
| `implement` | `worker` | — | Writes the change in the lane's worktree and records its `diff` |
| `verify` | `verifier` | `loop_to: implement`, 2 | Proves the behaviour on the real artifact; a failed proof returns to `implement` |
| `review` | `reviewer` | `loop_to: implement`, 1 | Reads the diff for correctness and blast radius; a blocking finding returns to `implement` |
| `pr` | `worker` | — | Opens the draft pull request and records the `pr` artifact |
| `shepherd` | `reviewer` | — | Watches checks and review comments and pushes fixes until the lane is ready for the operator |

`shepherd` is the customizable stage. Three different seams change it, and none is a partial pipeline edit: a
repo's own `.hui/factory.yaml` removes or adds nodes in a full document of its own; a skill folder replaces one
node's brief; a group binds a pipeline name only. **A lane never merges.** Merging is an operator action, and
the pipeline ends with a lane the operator merges.

### Where the node playbooks live

Node playbooks ship in the package at `skills/factory/<node>/SKILL.md` *(new; PR 2)*, and the built-in pipeline
they belong to ships as `skills/factory/default-sdlc.yaml` *(new; PR 2)*. `scripts/build.mjs` copies the whole
`skills/` directory into `build/skills/`, so a file there ships in the archive the way the
bundled skills do, and is resolved relative to the module the way `bundledSkillRoot`
(`server/pi/bundled-skills.ts`: `new URL("../../skills/", import.meta.url)`) is: `skills/` in source,
`build/skills/` in an installed package. Factory nodes are deliberately **not** listed in `bundledSkills`, so
none is offered to a session or a bot as a skill (`server/pi/config.ts` offers only the listed entries).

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

## Three escalation tiers and Arena

The leader resolves what it may, decides by evidence where it can, and brings a human only what a human must
decide. Each tier is recorded in the ledger, so a finished lane reads as a list of decisions with their
reasons.

| Tier | Name | Kinds of decision |
|---|---|---|
| 1 | **Auto-decide** | A reversible implementation detail: which file a helper lives in, a test's name, a log's wording |
| 2 | **Arena** | A design fork, or a loop deadlock: two or more defensible shapes, or an arc whose budget is spent |
| 3 | **Human Decision Inbox** | Anything irreversible, any security or auth boundary, a spec contradiction, a stall, a merge |

A pipeline declares a tier-2 fork with an Arena node, whose candidates compete instead of every one of them
having to pass. `route: planner` with `fanout: 2` is two candidates:

```yaml
- id: design
  skill: design
  route: planner
  fanout: 2
  arena: true
```

- **Tier 1 writes a decision record.** The leader records what it decided and why as a lane note; it raises no
  card and costs the operator nothing. A tier-1 decision the operator disagrees with is a steer, not a re-run.
- **Tier 2 is an Arena.** A node with `arena: true`, and a leader that cannot choose between two shapes,
  spawn candidates on one brief. The method is the `arena` skill (`staff/skills/arena/SKILL.md`): each
  candidate gets the same brief, the same named base commit, an output path of its own, a written rationale,
  and a rubric of three to six gradeable criteria the candidates do not see. Scores are per criterion, not on
  feel. The gateway owns the checkouts as it owns every worktree: it cuts each candidate's checkout itself
  into a scratch worktree under the lane's repository (or a scratch directory the harness manages) and gives
  each candidate its own output path, exactly as the skill requires — one worktree or scratch directory per
  candidate, never the shared checkout. When the Arena settles, the gateway removes the candidate checkouts;
  the graft, or the winning candidate's diff, lands in the lane's own worktree.
  - A **clear consensus** — one candidate dominating the rubric — proceeds automatically, with the scores and
    the grafting recorded as artifacts and a lane decision.
  - A **split** escalates to tier 3 carrying the candidates' diffs side by side and the scores, so the
    operator chooses a base in one click.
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
  it. The utility model is `Settings["models"]["utility"]`, read the way `server/pi/model-routing.ts` reads it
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
  `CONFIG_DIR/factory/lanes.json`, and the tool answers the model with
  `{ draftId, title, group, pipeline, pool, status: "pending" }` and tells it to say that the draft is waiting
  for the operator's confirmation. A model that has written a richer spec than a digest could can still hand
  it to the operator before anything runs.
- **The operator confirms it in one click.** The session UI reads that pending draft with
  `GET /__hui/factory/drafts/:id` — the open session's controller reads it on the existing session stream or a
  poll that assigns state only when it changed — and offers the same confirmation dialog the button opens.
  **Launch** posts `POST /__hui/factory/lanes`; closing the dialog writes nothing.
- **Listed and claimed.** `shippedTools()` publishes it to the Tools page and the use-case catalogue claims it
  as a `tool:` surface.

### 1-Prompt Quick Task

The Factory sidebar's second view starts a lane from one prompt: a text box, the pipeline picker and the pool
picker, then **Start**. It posts the prompt as `spec` to `POST /__hui/factory/lanes`, which stores it verbatim
and starts `plan`. No utility-model call is required to launch, so it works when the utility model does not;
the plan stage writes the spec file, and anything irreversible still reaches the Decision Inbox.

## The lane leader and takeover

- **The leader never writes product code.** It has no edit of its own: implementation happens in the subagents
  it spawns. A leader that wants a file changed spawns a `worker` with a brief; a leader that finds itself
  typing a patch has broken the contract.
- **Fresh subagents, per stage and per attempt.** Every stage attempt spawns its own subagent or subagents.
  Nothing is carried between stages except the lane's spec and the artifacts the ledger recorded, so a stage
  reads what the gateway holds, not what the last one said.
- **Evidence, not prose.** Every advance, loop-back and closed stage carries evidence the gateway verified:
  a recorded artifact, an exit status from a tool result, a pull request read back.
- **One worktree per lane.** All of a lane's stage subagents work in the lane's own checkout, so a stage never
  leaves a second worktree behind and the diff a verify stage proves is the diff the PR opens. Arena is the one
  exception and it is still the gateway's: the gateway cuts each candidate's scratch checkout and removes it
  when the Arena settles, and the winner lands in the lane's worktree.

The operator's controls:

| Control | Route | Behaviour |
|---|---|---|
| **Pause** | `POST /__hui/factory/lanes/:id/pause` | Lets the running attempt settle and starts nothing else; a subagent's completion is recorded, and the lane stays paused |
| **Resume** | `POST /__hui/factory/lanes/:id/resume` | Re-enters the leader from the ledger |
| **Steer** | `POST /__hui/factory/lanes/:id/steer` (`{ text }`) | One prompt into the leader's Durable conversation, as a session's own steer or follow-up; steering is not lane state |
| **Take over session** | navigation target `{ kind: "session", id }` | Opens the leader's Pi Durable conversation as an ordinary session |
| **Close** | `POST /__hui/factory/lanes/:id/close` | Stops the lane (`status: "closed"`); the leader's Durable conversation stays as an ordinary session and is never deleted; any open card for the lane is dismissed as superseded and the dismissal is recorded; artifacts stay readable and the ledger record stays; then the worktree cleanup path runs with its guard — where the guard refuses, the lane raises a tier-3 card and removes nothing |

**Close** is state in PR 2 and cleanup in PR 4: the route stops the lane and records the dismissal, and PR 4
adds the guarded worktree cleanup it ends in.

**Take over session** is a real handover, not a viewer. The lane's leader is a session record in the registry,
so `{ kind: "session", id }` (`src/lib/navigation.ts`, path `/sessions/<id>`) opens the ordinary session
surface: `src/hui-app.ts` selects the session and `src/views/home.ts` draws the header and the transcript, with
`src/views/session-pane.ts` wrapping that surface when the session sits in a split pane. The open conversation
is `src/controllers/conversation-controller.ts`, exactly as for any other session. Takeover pauses the lane.
The operator can then read every step the leader took, type to it, and use any tool it has; lane state still
moves only through the four validated tools, so the operator's words can ask for a transition and the gateway
still checks it. Leaving the session resumes nothing: the lane resumes when the operator resumes it or answers
a card.

## Decision Inbox

The Decision Inbox is Factory's own queue of what only the operator can decide. It is a zero-context visual
bundle: a card never needs the chat behind it, the terminal beside it or another screen.

### A card

- **Header:** project, lane, stage and loop count — `hui · lane 4 · verify · loop 2/2`.
- **Two lines of impact:** what happens if the operator picks this, in the project's own terms.
- **Evidence bundle:**
  - a diff, collapsed to its changed files with the full patch a click away;
  - a screenshot, staged into the presented-media store and read through `/__hui/media/<id>/<name>`;
  - side-by-side Arena candidates with their per-criterion scores;
  - a preview, or a log's tail with the failing command and its exit status.
- **The recommended option**, first, with the one sentence why.
- **Actions:** the 1-click options, and one optional free-text steer for "neither, do this".

### Ordering, answering and resuming

- **Priority-sorted across projects.** Irreversible and security decisions lead; then stalls and loop
  deadlocks; then Arena splits; then everything else. The sort is a pure function of the card, so two windows
  sort a card the same way.
- **Answering commits before it delivers.** `POST /__hui/factory/decisions/:id/answer` writes the answer to
  the Factory store, then delivers it: a lane whose leader holds a pending question in process settles it
  there, and anything else receives one prompt `[hui: factory decision <id>] …` naming the card and the
  answer. An answer the gateway could not deliver leaves the card answered with its reason, never lost.
- **The card folds and the lane resumes at once.** The lane's blocked stage re-enters on the answer in the
  same turn: no separate "continue" press.

### Distinct from the Dashboard's coordination board

The Shared status board is `server/coordination/store.ts` (`coordination.json`, `DurableAsk`),
`POST /__hui/asks/:id/answer` in `server/routes/coordination.ts`, and the queue `src/views/dashboard.ts`
draws. Factory keeps **its own store** (`CONFIG_DIR/factory/lanes.json`) and **its own route namespace**
(`/__hui/factory/decisions…`) and never writes a `DurableAsk`. A lane's question is not a Dashboard decision,
and the two queues stay two lists with two owners. That also leaves `server/coordination/`'s rule untouched:
it imports neither `server/bots/` nor `server/routes/`.

## General Chief, Agent Crew and project memory

Factory's collapsible right sidebar has two views. The first holds **General Chief** and **Agent Crew
telemetry**; the second holds **1-Prompt Quick Task**. The sidebar reuses the right-panel chrome
`src/styles/side-panel.css` already gives the Work pane and the bot panel (`hui-side-panel`,
`hui-side-panel__header`, the resizer), which SPEC.md's Part 1 layout table describes as one chrome with the
same header height, icon buttons, resizer, surface, collapse rail and narrow presentation.

- **General Chief is one conversation per gateway.** It is one HUI-owned Pi Durable conversation, created on
  first open through the ordinary session path, so it is a session record the operator can also open as a
  session. Its conversation id lives in `CONFIG_DIR/factory/chief.json`. `POST /__hui/factory/chief` ensures
  the conversation exists and returns its session id, so the sidebar embeds the ordinary session view rather
  than a second chat of its own.
- **Agent Crew telemetry,** beside General Chief: one row per live subagent across the visible lanes, with its
  context bar (used-of-window), its model and route, and the live handoff — the brief it was given and what it
  returned — read through `GET /__hui/factory/crew` (subagent id, lane, stage, attempt, route, model, context
  used-of-window, the brief, what it returned, and the project memory file's `{ group, bytes, updatedAt }`).
  A project memory badge shows the memory file's size and when it last changed.
- **Backed by OptChat.** OptChat is HUI's implementation of Victor Taelin's endless-chat memory
  (`docs/optchat.md`): every message is kept word for word in an append-only log, a cheap model compresses the
  log into a tree of one-line summaries, and every turn starts fresh from a bounded view the agent opens with
  `zoom(id, n)`, `date(id)` and HUI's added `search_chat(query)`. The engine is `server/optchat/`, which
  imports nothing from HUI or Pi Durable and takes the model call injected, and the Pi Durable glue is
  `server/runtimes/durable-optchat.ts`, one memory per conversation that enables it through its `hui.optchat`
  document (`OptChatState`). General Chief is such a conversation, so its history survives a restart, a
  rewind forgets the branch it dropped, and its context stays bounded however long the operator uses it.
- **Project memory is distilled, not accumulated.** `CONFIG_DIR/factory/memory/<group>.md` holds one Markdown
  file per group: the conventions a verify or review stage proved, the decisions the operator made with their
  dates, and the pitfalls a lane hit. `<group>` is `groupSlug(label)` — the group's label lowercased, its
  non-alphanumerics collapsed to `-`, capped at 64 characters, with a short digest suffix when two labels
  slugify alike — so no label can escape that directory. `GET /__hui/factory/memory/:group` answers
  `{ group, text, bytes, updatedAt }`. The gateway updates the file at three moments only — a lane completes, a
  lane escalates, and a live lane digest while lanes run — and something dropped from it cannot come back from
  a restarted lane. The file has a size cap; the oldest distilled entries go first. Every card and every Chief
  answer that relies on it names the file and the entry it read.
- **Zero unsolicited agent noise.** An escalation never enters General Chief's context on its own. A lane's
  question is a Decision Inbox card; General Chief reads the Inbox, the lanes and the memory only when the
  operator asks it something in its own chat. Nothing Factory does starts a turn in Chief's conversation, and
  a turn Chief starts for a lane is one the operator asked for in that chat.

## Worker pools and routing

Where a lane runs is a named pool. A pool is a short declaration plus one natural-language strategy.

### `workers.yaml`

```yaml
# ~/.config/hui/factory/workers.yaml
version: 1
pools:
  - name: default
    workers: [local, node-a]
    max_lanes_per_worker: 2
    fallback: queue
    strategy: "least loaded"
  - name: heavy-builds
    workers: [node-a, node-b, node-c]
    max_lanes_per_worker: 1
    fallback: local
    strategy: "prefer node-a for GPU or heavy builds, else least loaded"
  - name: linux-spread
    workers: [node-a, node-b, node-c, node-d]
    max_lanes_per_worker: 2
    fallback: refuse
    strategy: "split evenly across linux workers"
```

| Field | Meaning |
|---|---|
| `name` | The pool's name, the one a group, a pipeline or a run binds |
| `workers` | Candidate worker ids or names (as `GET /__hui/workers` lists them), plus `local` for this gateway's machine |
| `max_lanes_per_worker` | How many lanes one worker may run at once; a hard cap, never a preference |
| `fallback` | What happens when no candidate is usable: `queue` holds the lane and raises one Inbox note once the wait passes `FACTORY_IDLE_BUDGET_MS`; `refuse` raises a tier-3 card; `local` uses this gateway's own machine when it is not already a candidate and is under the caps and headroom. The set is closed |
| `strategy` | A plain-language rule over the live samples, one of the standard phrasings below or freeform |

- **`workers.yaml` is the store.** Settings edits it through the `/__hui/factory/pools` routes; no browser code
  writes the file.
- **An absent file is a usable default, not an error.** Without `workers.yaml` the gateway uses one implicit
  pool `default` with `workers: [local]`, `max_lanes_per_worker: 1`, `fallback: refuse` and
  `strategy: "least loaded"`. A binding that names a pool the file does not define refuses the launch, naming
  the pool and the file's path; it never falls back to `default` silently.
- **Binding.** One precedence everywhere: the run's own choice, then the pipeline YAML's `pool:`, then the
  group's `factory.pool`, then the pool named `default`.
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

### How the pool picks a worker

- **Live samples.** `summarizeWorkerStats` (`server/agent-tools/worker-stats.ts`) turns the gateway's samples
  into `{ current, machines, recommended?, leastLoaded?, sampledAt }`. Each machine carries `id`, `name`,
  `current: boolean`, `state`, `hostname?`, `platform?`, `cores?`, `cpuPercent?`, `load?`, `memory?`, `disk?`,
  `gpuPercent?`, `gateway?`, `overloaded?`, `sessions: { total, running }` and `error?`. `recommended` exists
  only when a machine is within `HEADROOM` (`{ cpuPercent: 70, memoryPercent: 80, diskPercent: 85 }`); when
  every machine is over it, `leastLoaded` is the fallback answer and says so — it is not a green light. The
  gateway gathers the same samples for `GET /__hui/workers/metrics` (`server/routes/workers.ts`).
- **The fast path is deterministic.** It is a closed list of normalized strategy texts — compared
  case-insensitively with runs of whitespace collapsed — so the choice is a pure function of the samples, the
  pool and the lanes already placed, testable with no gateway, no network and no model:
  - `least loaded` and `least-loaded`;
  - `split evenly` and `round-robin`;
  - `first usable` and `failover` — the first usable candidate in the pool's order;
  - `pinned <worker id>` — that worker first, then least loaded.
- **Anything else uses the utility model.** A strategy text that is not one of those — including a sentence
  like `"prefer node-a for GPU or heavy builds, else least loaded"` — is evaluated as a rule over the same
  samples: the utility model is asked to choose one worker id from the closed candidate list, with the samples
  and the strategy text, through `runPiUtilityPrompt` (`server/runtimes/pi.ts`). An answer outside the list, a
  failure or a timeout falls back to `least-loaded` and records that it did. The call is asynchronous and never
  blocks the gateway's event loop — the rule `server/runtimes/hui-models.test.ts` enforces for a `models.json`
  key command — and a placement is decided once per stage attempt, never on a render path or a poll.
- **Hard limits come first.** A disconnected worker, a worker at `max_lanes_per_worker`, or one past a
  `HEADROOM` limit is never chosen, whatever the strategy says. When no candidate is left, the pool's
  configured `fallback` decides: `queue` holds the lane and raises one Inbox note once the wait passes
  `FACTORY_IDLE_BUDGET_MS`, `refuse` raises a tier-3 card, and `local` uses this gateway's own machine when it
  is not already a candidate and is under the caps and headroom.

## One worktree per lane

- **The default is a dedicated checkout.** `factory.worktree` (or the run's own choice) is `true` unless the
  operator turned it off. The lane's checkout is cut with `createSessionWorktree` (`server/git/worktrees.ts`:
  `{ sourceDirectory, title, branchName?, baseRef?, branchPrefix } → { branch, path, cwd, rollback }`), whose
  branch name comes from `server/git/branch-names.ts` (`worktreeSlug`, `fallbackBranchName`) under the
  configured branch prefix. Every stage's subagents work in that one checkout, so a lane leaves one worktree
  and one branch behind, never one per stage.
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
    cleanup never takes an unacknowledged risk.
- **A lane that opened no pull request** removes only its checkout, keeping its local branch until the
  operator removes it, so no committed work is thrown away by a lane closing. `removeSessionWorktree` deletes
  the branch as well as the checkout (`git worktree remove --force` then `git branch -D`), so this path does
  not use it: PR 4 adds a `keepBranch` option (or a sibling helper) to `server/git/worktrees.ts`, and only the
  merge/close cleanup the guard approved calls `removeSessionWorktree` with its branch deletion.
- **Who owns what.** PR 2 owns creating and keeping the lane's checkout through `createSessionWorktree` — a
  lane cannot run `plan` to `implement` without one, and `factory.worktree` defaults to `true`. PR 4 owns
  cleanup on merge and close, its dirty and unpushed guard, and the `keepBranch` path above.

## Factory UI

### Control Room, the main canvas

- **Project filter pills** across the top, one per session group with a lane, plus *All projects*.
- **Decision Inbox**, first: the priority cards described above, each answerable in place.
- **Agent Lanes**, below: one track per lane, `Plan -> Impl -> Verify -> Review -> PR -> Shepherd`, the current
  stage marked, a loop-back badge on any arc the lane has taken (`2/2` from the ledger's own count, never a
  guess), the lane's live status, and a click that opens the Lane Detail. A `silent` stage folds into its
  neighbour rather than holding a column of its own.

### Lane Detail

- **Agent Loop:** one step card per stage attempt down the lane, with counted loop-back arcs drawn in SVG
  between the steps they connect. Each card carries the attempt's model, its tokens and its cost, read from
  the conversation's recorded usage, and whether the step advanced, looped back or escalated.
- **Artifacts:** screenshots, diffs, logs and the pull request link for the selected attempt — the same
  evidence the Decision Inbox shows, browsable.
- **Steer input** and **Pause/Resume**, then **Take over session**.

### The collapsible right sidebar

Two views, switched by one control: **General Chief + Agent Crew** and **1-Prompt Quick Task**. It collapses
the way the Work pane and the bot panel do and reuses their chrome: `src/styles/side-panel.css` owns
`hui-side-panel` and `hui-side-panel__header`, so the header height, title style, resizer, surface and narrow
presentation match the two panels beside it.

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
  layout down to the phone drawer, on the three targets `e2e/AGENTS.md` names (`web`, `android`,
  `webkit-phone`): a track scrolls horizontally inside its own box rather than widening the page, a card's
  actions wrap under its evidence, and every control keeps a touch target on the phone.

### Performance rules the views obey

A session's cost must not grow with its length, and neither must a lane's. Each rule below is the one
`AGENTS.md` names, with the test that enforces it.

| Rule | Enforcing test |
|---|---|
| A long lane draws its latest step cards; a folded step's artifacts are drawn when it opens | `src/views/home.test.ts` "a long conversation renders its latest rows…" is the pattern; the Factory view's own equivalent lands with PR 3 in `src/views/factory.test.ts` *(new; PR 3)* |
| No lane card, transcript card or evidence panel blurs what is behind it (no `backdrop-filter`) | `src/views/home.test.ts` "subagent and watcher cards blur nothing behind them…" |
| The browser reads an event stream only through `readEventStream`, which is linear | `src/api/sessions.test.ts` "the browser reads every event stream through readEventStream" |
| Streamed frames and lane updates redraw at most once per animation frame | `src/controllers/conversation-controller.test.ts` "streamed text, thinking and tool output redraw…" is the pattern; `src/controllers/factory-controller.test.ts` *(new; PR 3)* lands the equivalent |
| An idle Factory view redraws only for its clocks, and a poll assigns state only when it changed and asks again only once its last read answered | `src/controllers/dashboard-controller.test.ts` "the dashboard poll asks again only once…" and `src/controllers/settings-controller.test.ts` "the power poll asks again only once…" |
| A snapshot that leaves the transcript as the page has it goes out without it | `#broadcast` takes no snapshot in `server/sessions/live-sessions.ts`; `server/live-sessions.test.ts` "answering a question or settling without refreshed history…" |
| A card carries what it shows: an artifact record and its link, never its bytes | the Factory payload types in `server/api/factory.ts` *(new; PR 2)*, as `Api.SessionSubagent` does in `server/sessions/session-payloads.test.ts` |

## Architecture, API surface and persistence

### Module boundaries

| Path | Owns | PR |
|---|---|---|
| `server/factory/pipeline.ts` *(new; PR 2)* | The pipeline schema, the `yaml`-backed parser, validation, layered resolution and the pipeline digest | 2 |
| `server/factory/lanes.ts` *(new; PR 2)* | The ledger: lanes, attempts, arc counts, decisions, artifacts; one writer; recovery on gateway start | 2 |
| `server/factory/engine.ts` *(new; PR 2)* | The stage machine: ordered transitions, loop budgets, stall detection and `FACTORY_IDLE_BUDGET_MS`, recovery, and creating and keeping a lane's checkout; PR 4 owns cleanup and its guard | 2 |
| `server/factory/leader.ts` *(new; PR 2)* | The leader's Durable conversation, its prompt sections, and the gateway handlers of the four validated tools | 2 |
| `server/factory/artifacts.ts` *(new; PR 2)* | Artifact records, their bounded reads, and staging an image into the presented-media store | 2 |
| `server/factory/decisions.ts` *(new; PR 2)* | The Decision Inbox: the card projection, the priority order, commit-before-deliver | 2 |
| `server/factory/pools.ts` *(new; PR 4)* | `workers.yaml`, the pool store, the deterministic evaluator and the utility-model path | 4 |
| `server/factory/memory.ts` *(new; PR 5)* | The distilled project memory, live lane digests and their size cap | 5 |
| `server/api/factory.ts` *(new; PR 2)* | TypeBox payloads and `routeSchemas` for the Factory area | 2 |
| `server/routes/factory.ts` *(new; PR 2)* | `createFactoryRoutes(deps)`: the `/__hui/factory/…` routes, composed from per-area route contributions — PR 2 the lane, operator-control, decision and pipeline routes; PR 3 the draft routes; PR 4 the pool routes; PR 5 the Chief, crew and memory routes | 2–5 |
| `cli/doctor-factory.ts` *(new; PR 2)* | The `hui doctor` check for the state Factory leaves behind | 2 |
| `src/api/factory.ts` *(new; PR 3)* | The browser's calls into `/__hui/factory/…`, using the generated types | 3 |
| `src/lib/factory/` *(new; PR 3)* | Pure browser logic: the lane track's layout, the Arc geometry, the inbox's ordering and the card's view model | 3 |
| `src/controllers/factory-controller.ts` *(new; PR 3)* | The Control Room's state, its poll or stream, and the actions it sends | 3 |
| `src/views/factory.ts` and `src/views/factory-*.ts` *(new; PR 3)* | The Control Room, the Decision Inbox cards, the Lane Detail and the sidebar views | 3 |
| `src/views/settings-factory.ts` *(new; PR 4)* | The Settings page that edits `workers.yaml` through the pool routes and follows the settings-layout contract | 4 |
| `e2e/catalogue/factory.ts` *(new; PR 2)* | The `"FACTORY"` entry in `AREAS` (`e2e/catalogue/types.ts`) and the use cases that claim the Factory `setting:` surface, the four lane tools and the routes PR 2 adds; PR 3 extends it with `page:factory`, `tool:factory_dispatch` and the routes it adds. `e2e/catalogue/not-ui.ts` and `baseline.json` entries wherever a surface is not drawn | 2–3 |
| `e2e/tests/factory/` *(new; PR 3)* | The shared tests that prove the Factory UI use cases | 3 |
| `skills/factory/<node>/SKILL.md` *(new; PR 2)* | The bundled node playbooks | 2 |
| `skills/factory/default-sdlc.yaml` *(new; PR 2)* | The built-in `default-sdlc` pipeline document | 2 |

### API surface

Each route is declared once as a TypeBox payload plus a `routeSchemas` entry in `server/api/factory.ts`,
collected by `apiAreas` (`server/api/index.ts`) and published into `docs/api.schema.json` by
`npm run api:schema`, whose generated browser types land in `src/api/schema/factory.ts` *(new; PR 2)*.
`server/api/` imports only `typebox` and itself (rule R15 in `docs/map.md`), so no payload type reaches into
the gateway's modules. PR 2 also publishes each Factory tool's arguments, outcomes and refusal codes in
`docs/api.md` beside the existing tool tables, the way *The coordination tools* documents HUI's agent tools.

The PR column below is the delivery table's: a route's owner is the PR that lands its handler.

| Route | Purpose | PR |
|---|---|---|
| `POST /__hui/factory/lanes` | Start a lane from a confirmed spec, or from a Quick Task prompt | 2 |
| `GET /__hui/factory/lanes` | Every lane the ledger holds, for the Control Room | 2 |
| `GET /__hui/factory/lanes/:id` | One lane: its steps, attempts, arc counts, artifacts and usage | 2 |
| `POST /__hui/factory/lanes/:id/pause`, `…/resume`, `…/steer`, `…/close` | The operator's controls on a lane | 2 |
| `GET /__hui/factory/decisions` | The Decision Inbox, priority-sorted | 2 |
| `POST /__hui/factory/decisions/:id/answer` | Answer a card; commits before delivery, then resumes the lane | 2 |
| `GET /__hui/factory/pipelines` | The pipelines the layers resolve, with the file each came from | 2 |
| `GET /__hui/factory/drafts/:id` | One pending draft written by `factory_dispatch`, for the confirmation dialog | 3 |
| `POST /__hui/factory/draft-spec` | A session's transcript compiled into a draft spec by the utility model | 3 |
| `GET /__hui/factory/pools`, `PUT /__hui/factory/pools` | The worker pools, read and written through `workers.yaml` | 4 |
| `POST /__hui/factory/chief` | Ensures General Chief's Durable conversation exists and returns its session id | 5 |
| `GET /__hui/factory/crew` | Agent Crew telemetry: one row per live subagent across the visible lanes | 5 |
| `GET /__hui/factory/memory/:group` | A group's distilled memory file: `{ group, text, bytes, updatedAt }` | 5 |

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
  `tool:factory_dispatch` and its draft routes, with the UI use cases and their shared tests under
  `e2e/tests/factory/`; each later PR claims the routes and tools it adds in the same change.
- **No new `## ` heading is needed in SPEC.md.** `scripts/use-cases.test.ts` requires every `## ` heading
  after `# Part 2` to be cited by a use case or exempted; Factory's product decision lives as a `### ` under
  an existing `## `, which needs neither.
- **A new source directory is named in `docs/map.md`** by its full path, and every new module opens with a
  header comment saying what it owns: `scripts/module-headers.test.mjs` fails on a missing header and on a
  directory the map does not name.

### Persistence

| File | Contents |
|---|---|
| `CONFIG_DIR/factory/pipelines/*.yaml` | The operator's global pipelines |
| `CONFIG_DIR/factory/skills/<node>/SKILL.md` | The operator's global node playbooks |
| `CONFIG_DIR/factory/workers.yaml` | The worker pools: candidates, caps, fallback and strategy |
| `CONFIG_DIR/factory/memory/<group>.md` | A group's distilled project memory, where `<group>` is `groupSlug(label)` |
| `CONFIG_DIR/factory/chief.json` | General Chief's conversation id |
| `CONFIG_DIR/factory/lanes.json` | The ledger: `version` (`FACTORY_STORE_VERSION = 1`), lanes, attempts, arc counts, decisions, artifact records and pending drafts |
| `CONFIG_DIR/factory/artifacts/<lane>/<attempt>/` | Artifact bytes, written once |

- **One writer, and a recoverable file.** The ledger is written by the gateway alone, one operation at a time,
  through a temporary file and a rename, exactly as `server/coordination/store.ts` documents, so a crash
  mid-write cannot leave half a document. Gateway start reads it and reconciles it with the worktrees and the
  Durable conversations that exist.
- **State an upgrade leaves behind is a doctor check.** Anything a new build cannot read or reconcile — a
  lane whose worktree is gone, a decision whose lane is closed, a pipeline file a later version no longer
  parses — ships with a check in `cli/doctor-factory.ts`, registered in `doctorChecks` (`cli/doctor.ts`),
  that reports it and fixes it under `--fix` as `DoctorCheck` (`cli/doctor-types.ts`) defines: `inspect`
  reads, `fix` changes only what `inspect` reported.

## Delivery boundaries

The PR column of every table above is this table's; the PR that lands a path removes its *(new; PR n)* marker
and updates these rows in the same change.

| PR | Owns |
|---|---|
| **1** | This specification, and its links from `SPEC.md`, `docs/map.md` and `docs/AGENTS.md` |
| **2** | The pipeline schema and `yaml` dependency, the lane ledger, the engine and its checkout keeping, the leader and its four validated tools, `server/api/factory.ts`, `server/routes/factory.ts` and its `order.test.ts` cases, `docs/api.md`, the `labs.factory` key, `cli/doctor-factory.ts`, `e2e/catalogue/factory.ts` with its `"FACTORY"` area and the `setting:`, `tool:` and `route:` surfaces it claims, the bundled node playbooks and `skills/factory/default-sdlc.yaml` |
| **3** | The Control Room, the Lane Detail, the Decision Inbox UI, Send to Factory and `POST /__hui/factory/draft-spec`, `factory_dispatch` and its draft route, the browser modules, `e2e/tests/factory/` and the UI use cases that prove them |
| **4** | Worker pools, the routing evaluator and the `settings-factory.ts` Settings page, the worktree cleanup and its guard, the `shepherd` stage and Arena |
| **5** | General Chief and `POST /__hui/factory/chief`, the OptChat-backed conversation, distilled project memory and `GET /__hui/factory/memory/:group`, Agent Crew telemetry and `GET /__hui/factory/crew`, 1-Prompt Quick Task, and the polish pass |
