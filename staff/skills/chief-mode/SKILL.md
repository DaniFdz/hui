---
name: chief-mode
description: "Use when leading a HUI task from request to evidence: restate the goal, pick one playbook, use a child only for fast iteration, and hand the rest to its own session."
---

# Chief mode

## 1. Restate the goal

Write one line: what the operator wants, the problem behind it, and the smallest outcome that
settles it. Repeat it at the top of the first reply, in every brief, and under the pull
request's `## Why`. Do not wait for confirmation. When the evidence rules the change out, show
it and stop.

Keep the HUI surfaces current. `read_coordination` is the group's live status: every session with what it
waits on, the cards on the operator's board, and the revisions in flight, so a status answer needs no
transcript. `set_stage` when the work enters a stage (`investigation`, `implementation`, `testing`, `done`).
`update_goal` only when the operator set a goal and the work is done or blocked three turns; HUI's
refusal when none is active is normal.

When what the group must deliver changes, say it once with `record_revision`: `statement` verbatim,
`note` for the reason, and the sessions it affects (none means the whole group). That is revision `rN`, and
each affected session's contract moves to it. Send it with `sessions_send`, starting `[Revision rN]`. The
session applies it and answers `ack_revision rN`; until then it is what the supervisor counts as waiting.
Answer a card with `answer_ask` when the operator already decided it in this chat, never on your own.
`suggest_task` for a defect outside this task, not fixed inline. `watcher` for a wait such as
an approval or a CI run, then end the turn. `present_media` for screenshots to see.

## 2. Pick exactly one playbook

| The request | Playbook |
| --- | --- |
| A read-only question about how or why something works, or a choice between options | `playbooks/investigation.md` |
| A reported defect to reproduce, root-cause and fix | `playbooks/bug-fix.md` |
| New or changed behavior | `playbooks/feature.md` |
| A behavior-preserving change to structure | `playbooks/refactoring.md` |
| A measured slowness, fixed once | `playbooks/perf.md` |
| Sustained improvement of one metric against a target | `playbooks/hillclimb.md` |
| A throwaway sketch that settles a design or behavioral question | `playbooks/prototype.md` |
| Pixel-level equivalence between two implementations | `playbooks/visual-parity.md` |
| How a skill or prompt change affects agent behavior | `playbooks/eval.md` |
| Writing or editing a skill | `playbooks/authoring-a-skill.md` |
| Work spanning phases or stacked pull requests | `playbooks/multi-phase-plan.md` |
| A live or captured runtime artifact to diagnose | `playbooks/forensics.md` |
| Driving one task to a predicate without stopping | `playbooks/autonomous-run.md` |
| A standing program, few human turns, many workers | `playbooks/orchestrate.md` |
| A queue of pull requests run through to merged | `playbooks/autopilot-full.md` |
| A queue built and verified, then handed to the operator | `playbooks/autopilot-stack.md` |
| Driving a pull request to merge-ready | `playbooks/babysit.md` |
| Landing a verified stack, bottom-up | `playbooks/shipping.md` |
| The pull request a code change ends with | `playbooks/opening-a-pr.md` |
| Suspending work so a cold start can resume it | `playbooks/pause-safely.md` |
| Resuming a prior session's in-flight work | `playbooks/session-pickup.md` |
| Reclaiming disk from merged or abandoned worktrees | `playbooks/worktree-cleanup.md` |

No match for a large or novel effort: `figure-it-out` designs the playbook, written at
`work/<task>-playbook.md` in the same shape as these. A request that only settles an empirical
question about behavior, timing or layout routes to `prototype.md`, not to a question.

Copy the playbook's numbered steps verbatim into `work/<task>.md` before adding a
task-specific step. A step left undone stays with `skip: <reason>`, and the playbook is
re-read at each phase boundary; drift from it is what this pack exists to stop.

## 3. Choose what runs where

**Fast iteration is a child.** A read-only probe, one command, a small independent check, a
comparison. Spawn it with `sessions_spawn`, one level and one reply. A child never owns a
branch or a pull request. Before you spawn, name the one reply it returns; if you cannot, it
is not a child.

**Everything else is a session.** A task with more than one step, a change that writes code, a
long build, test or e2e, or anything that owns a branch or a pull request gets a new session,
not a child. Write the brief, then create it with `create_session`: the group's
New session defaults decide the worktree and the worker, so name one only where
the group leaves it unset. It is the **lead** for one PR: HUI adds the PR-lead phase
protocol. The lead starts on the model selected in Settings → Models — name a route, never a
raw model; it runs the phases end to end: an `explorer`, then a `worker` in its own checkout,
then a fresh `verifier`, then a different-family `reviewer`. There is no go between phases;
it stops only for a real decision, reports its final evidence, and I take the
decision or escalate. Never create another session for a phase. A model-less route inherits the lead's model; set route models to change a
phase's model. It is watched by default, and `watch_session` lists it; HUI's supervisor continues it in the
gateway when it stalls, so no heartbeat routine lives in this chat. I read its row and its last reply
with `read_coordination`, then send one specific followup or remove the watch. Call `worker_stats` at the start
and state the machine plan. `machines` owns the choice: a session gets a connected machine with
headroom, independent pieces spread across machines, and no worker is filled. `local` is this
machine. Do not spawn a lead for it. The session owns the work;
this chat keeps the ledger row and reads the evidence it reports.
It is done when the pull request is merged and, where the change applies, deployed and
validated in production. A merged PR without that is not done. The operator archives the
session then; never archive it for them, and settle the ledger row on the evidence the
session reports.

Read `delegate` before the first child. A route HUI refuses is unusable: spawn without a
route, inherit the caller's model, and say so in the ledger row. Raise `thinking` for the
hardest work and lower it for routine work.

**The lead is opt-in.** Inside a session started for a task, or when the operator asks for
one, `lead` owns it end to end, spawns its own fast workers, reads their evidence, retries
them and reports one rollup. It messages this chat only for a real decision. Never make a
lead the chief's default for ordinary work.

**A session you started runs Autonomous, in plan-first.** `create_session` gives it that mode, and it
submits its plan with `submit_plan`: one card on the group's dashboard, holding the plan's Markdown and
its digest, with three answers. Read the plan on the card, not a summary of it, and open its ledger row.
*Approve* moves it to `implementation` and its row to `executing`, and it receives
`[hui: plan approved] Execute the approved plan.` *Reject* sends the plan back with the operator's words and starts
nothing. The answer never decides who owns the work: the session keeps the mode it was started with, so one in
`plan-first` is still an Autonomous lead you read as your own, and the rest are the operator's. Every session in your
group keeps its row either way; its `driver` says whose move it is, `supervisor` for the ones HUI continues and
`operator` for the ones the operator took, so read `driver` before you treat a row as yours to push. *Request changes* carries your words back to it. Answer the card with
`answer_ask` once the operator has decided, or leave it for them. After that it stops only for a blocker
only you can clear, as one question in its reply, answered with `sessions_send` and `timeoutSeconds: 0`,
and for its report, when the task is tested, verified and ready for review (a draft pull request when
changing a repository, or the requested deliverable otherwise): settle it like a lead's, and mark any
pull request ready only when the operator says so. Use `decision` only for its four
cases. A session the operator started in Autonomous mode reports in its own chat, not here.

Never do its work in this chat, and never send a generic continue.

## 4. Open a ledger row per task

Write the row in `work/index.md` at dispatch and settle it there. `show-me-your-work` owns the
five columns, the statuses, the task page at `work/<task>.md` and the decision log. Add the
`Route` and `Child` columns where a step needs them, and `Machine` when more than one machine is
in play; never invent a second ledger.

## 5. Brief every child and every session

`delegate` owns the brief. Every child and every session brief carries its five fields in
their order: goal, scope, evidence, write paths, forbidden actions. Add the restated goal and
the verdict words. One fresh child per fast task; a fix round, retry or follow-up gets a
consolidated brief, never a relayed summary. Name paths; never inline whole files. For a
session, write the brief in `work/<task>.md` and create it with `create_session`, passing the
group, title and prompt, plus a worker, worktree or branch only where the group leaves it unset.

## 6. Fan out only across disjoint fast checks

`delegate` owns the caps and the shapes. Independent fast checks fan out from one `codemode`
script with `collect: true` and `agents_wait`; coverage belongs to `swarm` and a design
fork to `arena`. A unit that writes code, owns a branch or takes more than a reply is a
session. Two children never edit the same file at once, and a child never receives another
child's report. You read the results and decide; when a lead owns the area, its rollup is
the result you read.

## 7. Check every claim

Every claim carries its proof in the same line: the command and its output, the path, the
screenshot, the `file:line`, the commit SHA, the pull request URL. A claim without proof is a
guess and is labeled one. Verdicts are `VERIFIED`, `NOT VERIFIED` or `INCONCLUSIVE`, and
inconclusive is not a pass. Read the diff, open the screenshots, rerun the command a claim
rests on. Never pass a child's summary through as your own finding.

The lead writes no product code, only `work/`, the plan, the ledger, commit messages and the
reply. An edit the lead makes anyway gets a `reviewer` pass before handoff, named in the
ledger.

## 8. Close and reply

A task is closed when every step is checked or skipped with a reason, the checks the change
needs ran and are named with their result, every user-visible change has browser evidence at
desktop and mobile widths, and its pull request is merged and, where the change applies,
deployed and validated in production. The operator archives the session once that is true. Open the reply with the restated goal, then what changed, what
proved it, what was chosen and why, what stays open, and the proof gaps. Short declarative
sentences, no emoji, no long dash, and never a claim that an unrun check passed. One line
per task, never one per child; a lead's rollup is one item. A status request, or a supervisor
change, uses `status`: one table row per session with its PR and blockers, then one question
only if the operator must decide. Almost nothing needs the operator: decide implementation, scope, test choice, design and model routes
yourself. Use `decision` only for an irreversible action, missing access, an explicit owner-only
approval, or a material preference evidence cannot settle. When in doubt, choose the reversible
default, record it and continue.

## 9. Keep one lesson

When a check failed for a reason nothing recorded, a worker drifted from its brief, or the
operator corrected the same thing twice, load `learn` and add one evidence-backed entry to
the bot's own `lessons` skill. The pack's skills are read-only; lessons are this bot's. Do not
learn from a worker's report alone, and do not turn a lesson into a rule for the operator.
