# HUI Repository Guide

Read this file and the nearest scoped `AGENTS.md` before changing a subtree.
Keep root rules limited to repository-wide constraints; put implementation
details in the owning directory guide.

## Start

- Inspect `git status --short` before editing. This is a shared checkout: preserve
  unrelated and in-progress changes, never stash/reset/clean them, and coordinate
  overlapping edits with the owning agent.
- Read `SPEC.md` and `docs/api.md` before changing a product contract. Inspect
  the current implementation before adding an abstraction.
- [docs/map.md](docs/map.md) maps areas to their owning modules. Every source
  module starts with a header comment saying what it owns; keep it true when you
  change the module, write one for each new module, and name new source
  directories in the map (`scripts/module-headers.test.mjs` checks both exist).
- Use npm and the checked-in scripts. Do not edit `dist/`, `node_modules/`, or
  generated output by hand.

## Architecture

- HUI is a Lit browser application (`src/`) backed by a standalone Node gateway
  (`server/`); Vite is for development and web builds. `cli/` owns installed
  gateway lifecycle and release selection. PI owns agent configuration, skills,
  context files, models and credentials. New sessions run on Pi Durable: one
  harness in the gateway owns their conversations, runs, queues and crash
  recovery in HUI's store (`server/runtimes/durable*.ts`). HUI owns
  presentation, its session registry, default prompt and HUI tools. Sessions
  created before Durable keep running on PI's SDK worker, which owns their JSONL
  transcripts, until `hui doctor --fix` moves them; retain that worker and its
  explicit CLI fallback.
- Keep the browser free of filesystem and child-process access. All PI and local
  state access crosses typed `/__hui/` routes owned by `server/`.
- The browser consumes `/__hui/` only. No code is shared between `src/` and
  `server/`, `cli/` or `desktop/`. `scripts/boundaries.test.mjs` enforces this
  and the other dependency rules in `docs/map.md`, with no exceptions. The
  server publishes its payloads as JSON Schema (`docs/api.schema.json`,
  `GET /__hui/api-schema`), and the browser's payload types are generated from
  it with `npm run api:schema`.
- Runtime integrations implement the generic contract in `server/runtimes/`.
  Do not leak PI-specific protocol details into views.
- The agreed product currently uses full access. Do not introduce Agents,
  Approval, or Approvals surfaces without a new product decision.
- Keep APIs narrow, state ownership explicit, and TypeScript strict. Prefer small
  pure helpers and tests at the boundary that owns behavior.

## Validation

- Focused tests: `npm test -- <test-file>`; full unit/integration suite: `npm test`.
- Type safety: `npm run typecheck`. Production bundle: `npm run build`.
- Package/lifecycle changes: `npm run test:package` installs and exercises a real
  archive using temporary prefixes and isolated HUI/PI state.
- For UI verification and pull request artifacts, follow
  [hui-visual-verification](.agents/skills/hui-visual-verification/SKILL.md).
  The repository-owned skill is the shared procedure, independent of editor.
- The shipped [create-verification-skill](skills/create-verification-skill/SKILL.md)
  generates verifiers for other projects. Keep its portable source and license
  intact; it does not replace HUI's own visual verification procedure.
- User-visible changes require a real Browser-tool E2E check through the running
  app, in addition to focused automated tests. Exercise the UI rather than only
  calling its HTTP endpoints, inspect the resulting screen, and report any proof
  gap explicitly.
- Phone shell work: `npm run mobile -- doctor` prints the pinned toolchain,
  emulator and device state; `dev` builds this checkout's Connect page and debug
  APK, installs it and launches it against a gateway; `test` runs the shell's JVM
  tests; `screenshot <path>` captures the screen. The loops, ports and the
  two-worker setup are in `mobile/AGENTS.md`.
- The shared suite has `web`, `android` and `webkit-phone` targets; see
  `e2e/AGENTS.md` for their scope and `mobile/AGENTS.md` for native toolchains.
  The mobile workflow also builds Android, runs the shell's JVM tests and
  exercises the iOS simulator.
- Never weaken assertions, add sleeps, or hide failures to make a check pass.
  Synchronize on observable state and fix defects at their owning boundary.
- A unit or integration test waits on the state the behaviour produces, never on
  the wall clock: `scripts/test-hygiene.test.mjs` scans every `*.test.ts` and
  `*.test.mjs` under `src/`, `server/`, `cli/`, `scripts/`, `bin/`, `desktop/`,
  `evals/` and `mobile/connect/`, and refuses a promise a timer resolves or a
  `sleep`-style helper call. A wait inside a loop that re-checks its condition
  passes, and `quietWindow` exists only to assert that something never happens.

## Performance rules and what enforces them

HUI runs on phones over slow links, so a session's cost must not grow with its
length. Each row names the test that enforces it; `scripts/instructions.test.ts`
fails when a cited title or path stops resolving. Add a row when a review
corrects a new kind of slowness.

| Rule | Enforced by |
| --- | --- |
| A snapshot that leaves the transcript as the page has it goes out without it. | `#broadcast` takes no snapshot, only `#broadcastState` or `#broadcastTranscript` (`server/sessions/live-sessions.ts`, typecheck); `server/live-sessions.test.ts` "answering a question or settling without refreshed history…" and "a browser's stream starts from the transcript it holds…" |
| A list or card carries what it shows: a subagent's card, not its task or report. | `server/sessions/session-payloads.test.ts` (`Api.SessionSubagent` type); `server/agent-tools/subagents.test.ts` "a parent's snapshot shows each child's card…" |
| A refresh keeps the list the shell already shows; only a read with no list behind it draws placeholders, because swapping the sidebar's rows collapses its scroll. | `src/controllers/sessions-controller.test.ts` "a refresh keeps the list the sidebar already shows…"; `e2e/tests/sess/archive-restore.e2e.ts` "the sidebar keeps its place when archiving refreshes the list" |
| The browser reads event streams with `readEventStream`, which is linear. | `src/api/sessions.test.ts` "the browser reads every event stream through readEventStream" |
| A long conversation draws its latest rows; a folded activity draws its items when it opens. | `src/views/home.test.ts` "a long conversation renders its latest rows…" |
| A per-session surface draws what the page shows, never how long the conversation is: ten times the history may not grow its drawn elements by more than 1.25×. | `src/views/render-cost.test.ts` "a conversation draws the same elements at 200, 400 and 2,000 entries", "a closed activity trail draws the same elements however many calls it holds" and "a session row draws the same elements however long the list is…"; what a custom directive draws itself, such as the position rail, is outside its template walker |
| The transcript's subagent and watcher cards blur nothing behind them (no `backdrop-filter`). Each blurred card added composited layers, and in a long chat whole rows stayed blank while scrolling. | `src/views/home.test.ts` "subagent and watcher cards blur nothing behind them…" |
| A session row draws its actions menu when it opens. | `src/views/shell.test.ts` "a session row draws its actions menu only once it opens…" |
| A closed picker paints nothing: the model chip's menu queries no pane or row until the toggle that opens it repaints them. | `src/views/home.test.ts` "the model chip drills from providers…" (`syncModelPicker` returns before its first query while closed) |
| Hiding helper or bot session trees builds the parent index once for all roots, not once per helper, including archived ones. | `src/lib/session/sidebar-sessions.test.ts` "hiding many Swarm trees reads parent links once per projection" |
| A discarded view cancels its unfinished reads, and a disconnected client never serializes its reply. | `src/controllers/conversation-controller.test.ts` "a conversation whose element is removed…"; `server/http/route.test.ts` "a disconnected client does not serialize…" |
| A stalled load fails or retries; a progressing HTTP transcript has no total download deadline. | `src/api/request.test.ts` "a JSON response that stops delivering bytes…" and "a JSON download that keeps making progress…"; `src/api/sessions.test.ts` "a stalled session-stream…" and "an established session stream allows a slow first snapshot" |
| Streamed frames redraw at most once per animation frame. | `src/controllers/conversation-controller.test.ts` "streamed text, thinking and tool output redraw…" |
| An idle conversation redraws only for its clocks, and a poll assigns state only when it changed and asks again only once its last read answered. A live turn's activity clock redraws once a second and stops the moment the turn settles. | `src/hui-app.test.ts` "an idle conversation redraws for its clocks…", "the main app's bot roster redraws…" and "a live turn's activity clock redraws once a second…"; `src/controllers/settings-controller.test.ts` "the newest power read wins…" and "the power poll asks again only once…"; `src/controllers/dashboard-controller.test.ts` "the dashboard poll asks again only once…" |
| A model request never blocks the gateway's event loop, which every Durable session and browser request waits on: a models.json `!command` key runs asynchronously, once per request as in PI. | `server/runtimes/hui-models.test.ts` "a models.json key command runs while the event loop keeps going…" |
| An OptChat compaction request's context stays bounded even when a backlog or stalled merge leaves its view over budget; the history itself is not truncated. Ready leaves and merges both advance, and a held early merge does not make the merge scheduler rescan its growing suffix on each completion. | `server/optchat/memory.test.ts` "a reopened backlog bounds every model context…"; `server/optchat/view.test.ts` "a stalled compaction batch caps context…" and "bounded contexts do not rescan…"; `server/optchat/compactor.test.ts` "a mixed backlog makes progress…" and "a held early merge does not make the scheduler rescan…" |
| A model list read never cancels the catalog fetch it exists to show, and reads the saved catalog once per file change rather than once per provider. | `server/runtimes/model-catalog.test.ts` "a list read never aborts the catalog fetch it is meant to expose" and "the store answers a repeated read from its parse of the same file generation…" |
| Usage reuses counted histories only when registry changes preserve attribution, and commits a conversation's counters only after every page succeeds. | `server/usage.test.ts` "a session that joins the registry…", "a cached scan rereads…" and "a repeated, emptied or interrupted read…" |
| A lane's cost reads each finished conversation once and reuses its counted spend across polls; only a session whose history moved, whose runtime is generating, or whose history identity changed reads again, and the last only afresh. | `server/usage.test.ts` "a lane spend reader reads a finished conversation once and picks up a newly appended entry incrementally", "a lane spend reader refreshes a generating session without a registry-stamp change" and "a lane spend reader replaces cached spend when a session's history identity changes" |
| A gateway restart resumes the Usage scan from the counters it already wrote, instead of reading every history again; a smaller registry still reads. | `server/usage.test.ts` "a restarted gateway resumes a Usage scan…", "a registry that has not moved answers from the cache without reading" and "deleting a session reads the histories again…"; `server/usage-cache.test.ts` "two writes at once keep both zones…" |
| A registry read over an unchanged `sessions.json` serves a shared readonly cached parse without re-reading it; a write uses one fresh unique temporary file and an atomic rename, and registry changes waiting behind a write share one write, each caller answered only after its change is on disk. | `server/sessions/registry-persistence.test.ts` "an unchanged registry read reuses the cached parse without reading the file", "an external rewrite invalidates the cache and a corrupt file is never cached or overwritten", "waiting registry mutations share one atomic write and keep their order", "a throwing mutator rejects only itself and the rest of its batch still commits", "a mutation enqueued while a write is in flight joins the next shared write", "a settle called on an idle queue waits for a write enqueued after it" and "a failed registry write rejects its batch and leaves the committed state for the retry" |
| A registry write emits the exact pretty-printed registry bytes from cached per-chunk array fragments, reusing a chunk whose records or groups are unchanged, and caches the reader-visible normalization without re-reading or re-parsing the file. | `server/sessions/registry-persistence.test.ts` "a registry write emits the exact pretty-printed bytes", "a registry write reuses unchanged chunks across a multi-chunk document", "a written registry caches reader-visible normalization without rereading the file" and "a write after reading a stored ungrouped session caches nothing a fresh read refuses" |
| A change to what opening, streaming or listing a session sends or draws is measured on a slow link. | Judgment: the procedure and the last numbers are in `e2e/remote-loading.browser.md`. |
| The Agent Crew payload carries summary rows only: labels at most 120 characters, brief and returned at most 400, at most 24 lanes and 12 subagents each, and a lane's prompt, manifest or report never rides. | `server/factory/crew.test.ts` "a lane with a long prompt and a long summary sends only bounded text and never the prompt" |
| A number in a view counts to its new value in one bounded loop and then stops; a readout that ticks every second, like a clock, is never counted. | `src/components/hui-count.test.ts` "a change of value starts one loop, and the number already on screen starts none" and "nothing animates outside a change of value" |

## Presentation patterns

- A stack of overview cards takes its column count from the number of cards it
draws, never from the room available: `lib/card-grid.ts` with `styles/card-grid.css`
lays the Usage overview and the Usage rankings out so no last row trails off
with one card.
- A Settings page draws only through `views/settings-layout.ts`: its intro,
section, group, row, status, state, value and action helpers write every
`.settings-*` class, so a page passes content and never a class name. A control
HUI owns uses HUI's component: that module's choice (`hui-select-picker`, never a
native `<select>`) and switch for every choice and boolean, its text helpers for
`.settings-input`, `.btn` for an action, and a hover or focus detail opens HUI's
tooltip (`data-hui-tooltip` or a page-owned card with `role="tooltip"`), never a
native `title`. Enforced by `scripts/settings-patterns.test.mjs`; the anatomy it
writes is the one the pinned `openclaw-reference/settings.css` documents.

## Change Discipline

- Keep plans and progress out of the tree. A plan, a goal, a status ledger or a
  roadmap describes one run, goes stale, and conflicts with every other run's
  copy: it lives in the conversation, or in `work/` for the scratch files a run
  needs, which Git ignores. The repository holds contracts, user docs and
  evidence notes. Delete a plan file instead of updating it.
- Keep behavior changes, tests, and contract documentation aligned in one task.
- A user-visible change adds or updates its use case in `e2e/catalogue/` and ships with a shared test in
  `e2e/tests/` that passes on the web (`npm run e2e`), unless the use case is excluded there; catching up baseline
  use cases follows `e2e/AGENTS.md`, which has the catalogue and test rules.
- A user-visible change passes the phone targets too: `android`, the shared suite in the app's WebView, and
  `webkit-phone`, the suite in mobile WebKit. A use case's phone requirement is part of its catalogue entry.
  A change under `mobile/` carries emulator screenshots captured through the
  [visual-verification skill](.agents/skills/hui-visual-verification/SKILL.md) and runs the iOS smoke job.
- Do not add dependencies, alter persisted formats, or delete PI/HUI user data
  without explicit approval. Tests use temporary directories and isolated processes.
- A change that leaves existing persisted state behind (a format, location or
  runtime switch) ships with a `hui doctor` check that reports it and fixes it
  under `--fix`; see CONTRIBUTING.md.
- Commit every `package.json` dependency change together with the updated
  `package-lock.json`; the Lockfile workflow runs `npm ci` on a clean checkout.
- Before handoff, review the diff, run the narrowest relevant checks plus required
  broader checks, and state exactly what ran. Never claim an unrun check passed.
- Finish each iteration by committing the validated HUI changes, pushing the
  branch and opening or updating its pull request. Never commit screenshots or
  videos to a working branch or `main`; publish them as a GitHub pull request
  artifact with `gh pr-artifact` and link that artifact from the PR description
  instead of embedding captures in the description or uploading them with
  `gh pr --attach`. If artifact publishing fails, keep the PR draft and report the
  proof gap rather than storing media in the source tree. Keep unrelated changes
  and personal workspace files out of commits.
- This repository is public. Keep Datadog-internal material out of commits, PRs,
  issues and comments: internal tools, infrastructure, hostnames, repositories,
  services, people, channels and workflows that only work inside Datadog. They
  belong in local skills or extensions. Features built on Datadog's public product
  and APIs, such as the Datadog embeds, are fine.

## Repository state rules and what enforces them

| Rule | Enforced by |
| --- | --- |
| A plan, a goal, a ledger or a roadmap is never committed; a run's scratch files live under the ignored `work/`. | `.gitignore` (`/work/`); `scripts/repository-docs.test.mjs` "a plan, a goal, a ledger or a roadmap is not committed", "the repository root holds only the project's standard documents" and "a run's scratch files under work/ stay out of Git" |

## Pull requests

- All changes reach `main` through a pull request. Never commit to or push `main`
  directly, including documentation, version bumps and release commits.
- Branch from an up-to-date `origin/main` and keep each PR to one coherent change.
  Branch names are free-form.
- Commit messages and PR titles start with a Conventional Commits type: `feat:`,
  `fix:`, `docs:`, `refactor:`, `test:` or `chore:`. Release PRs use
  `chore: release vX.Y.Z`. The Pull request checks workflow enforces the title,
  the template's sections and a Checks section that names a command.
- The PR description follows the template: what changed, why, the exact checks
  that ran, a link to the pull request artifact for visible UI changes and any proof gap.
- The owner reviews every PR. Merge only after the owner explicitly approves that
  PR and its checks are green; address review feedback with new commits on the
  same branch.
- Leave no review comment unattended. Once its suggested action is pushed, resolve
  the thread. If it is declined, unclear or needs discussion, reply in the thread
  so the reviewer sees it and leave it open.
- Merging an owner-approved version-bump PR authorizes automatic release
  publication after checks pass. Ordinary PRs do not publish releases; every
  `main` commit that passes the Nightly workflow replaces the rolling
  `nightly` prerelease, which only `hui update --nightly` installs.
  Create manual recovery tags only when the owner asks.

## Installation and release workflow

- User installation and developer onboarding live in `README.md`, with longer
  user reference in `docs/guide.md`; the fuller contribution loop and release
  checklist live in `CONTRIBUTING.md`.
- A release that adds user-visible features ships with a captioned, silent demo
  video of them: follow
  [hui-release-video](.agents/skills/hui-release-video/SKILL.md).
- The repository is private and HUI is distributed as a `.tgz`, not through the
  public npm registry. A new machine can clone `main`, run `npm ci` and `npm pack`,
  or download a checksum-paired archive from a GitHub Release once one exists.
- Source iteration uses a feature branch and `npm run dev`/`npm run desktop`.
  Installed-package iteration must include `npm run test:package`; do not run a
  development gateway and an installed gateway against the same PI transcripts.
- Version-bump PRs validate and upload a candidate package, checksum and generated
  changelog covering all changes since the last stable tag. After an approved PR
  merges, the workflow revalidates the `main` commit, creates its matching
  `v<version>` tag and publishes the GitHub Release with that changelog.
  Manual matching-tag runs remain available for explicitly requested recovery.
- Preserve the shared checkout's unrelated work when packaging or documenting a
  release. Never package a dirty checkout by accident.
