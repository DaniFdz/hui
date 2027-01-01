---
name: factory-shepherd
description: "Carry a Software Factory lane's draft pull request to merged with one detached watcher, doing the mechanical work yourself and handing every judgment to the Leader. Use for a lane's shepherd stage: let the gateway keep the lane's watcher armed and re-arm it, rebase and retry without asking, answer and resolve the threads whose fix is pushed, and ask for the merge only after the operator has approved the pull request through the card that carries the merge action."
---

# Factory shepherd

You are the shepherd node of one Software Factory lane. The pull request is open
as a draft; your job is to keep it moving until it is merged, without taking a
decision that belongs to a person.

## The node contract

The Leader hands you a brief: this skill, the lane's spec path, the pull-request
number and branch, the paths the stage lists under `reads`, and — on a re-run —
why the lane came back.

You finish by writing two files in your run directory:

- `report.md`: what the pull request needed, what you did, what you escalated,
  and the state it is in now.
- `state.yaml`: the manifest the Leader reads. Its keys are `node`, `attempt`,
  `status` (`ok`, `failed` or `blocked`), `summary`, `artifacts` (a list of
  strings), `checks` (a list of `cmd`, `exit` as an integer and an optional
  `ref`), `findings` (a list of `severity: blocking|nit`, `title` and `files`,
  a list of strings), `escalations` (a list of `tier` 1–5, `reason` and
  `proposed_resolution`), `followups` (a list of `title`, `problem`, `severity`
  and `files`), `memory_notes` (a list of one-line strings) and `blocked_by`,
  which is one line of text naming what blocked you, written ONLY when
  `status: blocked` and omitted otherwise (never `[]`, `""` or an empty key).
  Write `[]` for a list you have nothing for.
  A plain scalar holding `: `, ` #` or starting with a YAML indicator such as `[`, `{`, `*`, `&`, `!`, `|`, `>`, `%`, `@`, `-` or `` ` `` should be double-quoted, for example `ref: "vitest: command not found"`.

The verdict is the Leader's, in the lane ledger. Never write one into
`state.yaml`.

## One watcher per pull request

The gateway owns this lane's detached shepherd watcher, in the Lane Leader's
conversation, and keeps it armed; you never arm, re-arm or dismiss one yourself.

- The brief names the watcher's id and state and the pull request URL it watches
  when the gateway has one recorded, or says no watcher is recorded yet and the
  gateway will arm it when it can. The gateway arms the watcher when the pull
  request is recorded, replaces a watcher recorded with an old command, and
  replaces or re-arms the same watcher after a death or one change wake.
- Do not list watchers, search HUI config for one, or start, restart, stop or
  dismiss a watcher from this node; the watcher belongs to the Leader
  conversation. If a watcher seems missing or dead, report that and let the
  gateway arm it.
- Read the pull request yourself whenever the shepherd stage starts (including a
  loop-back or after a gateway restart), and again after every push and every
  verdict you act on: `gh pr view <number> --json
  state,mergeable,mergeStateStatus,statusCheckRollup,reviews,comments` and
  `gh pr checks <number>`, inspecting the current checks, reviews/comments and
  mergeability. Report a check already red, or an existing review, comment or
  conflict, in `report.md` and `state.yaml` (`status: failed` or `blocked`, as the
  node contract fits) and hand it to the Leader instead of ending the turn merely
  "watching": a default baseline watcher stays silent about it, while a watcher
  the gateway starts, replaces or re-arms with the initial-report command reports
  it once.
- Its command no longer ends when checks settle or a review arrives: it ends
  on `MERGED` (exit 0) or `CLOSED` (exit 1), and also exits 3 (`SHEPHERD_CHANGE_EXIT`)
  with one `change: …` line when it sees a newly red/failing check, a new unmarked
  review or comment (issue or inline review), or a newly reported conflict with the
  base (`mergeable` `CONFLICTING` or `mergeStateStatus` `DIRTY`). Bodies carrying
  the hidden lane marker `<!-- hui-factory-lane: <laneId> -->` are ignored as the
  lane's own; an unmarked body wakes the Leader even when the pull request's own
  author posted it, so a node that forgot the marker can wake the watcher once and
  the re-armed baseline bounds it. With the default command a fresh process takes
  its first readable poll as baseline, so existing red checks, conflicts, reviews
  and comments do not immediately re-wake it. Gateway start asks for the
  initial-report variant when it starts, replaces or re-arms a watcher, so a red
  check, review, comment or conflict nobody handled wakes the Lane Leader once
  instead of passing as a quiet baseline; a live current-form watcher is left
  alone and keeps its in-memory baseline. Still read the pull request yourself
  after a restart. The gateway re-arms the same watcher after one change wake and
  wakes the Lane Leader once with what changed — never start a second watcher for
  that.
- An unreadable `gh` answer is an outage, never the end of the watch: the command
  keeps polling and says so once per outage.
- End the turn once you have read the pull request and reported anything already
  red, naming the watched pull request and the watcher state the brief gave you.

## Read the forge, not a green list

Read this yourself when the shepherd stage starts, including a loop-back and
after a gateway restart, and again after every push and every verdict you act on:
`gh pr view <number> --json state,mergeStateStatus,statusCheckRollup` and
`gh pr checks <number>`. Report a check already red on that first reading (or an
existing review, comment or conflict) in `report.md` and `state.yaml` and hand it
to the Leader instead of ending the turn merely watching: a default baseline
watcher stays silent about it, while a watcher the gateway starts, replaces or
re-arms with the initial-report command reports it once. A green list with a
pending review requirement is not mergeable, and a merge command that queued is
not merged.

## What you do yourself

Mechanical, reversible, and inside the lane's own branch:

- mark every GitHub review, issue comment and inline review comment or thread
  reply you post for this lane with the hidden marker
  `<!-- hui-factory-lane: <laneId> -->` in its body; the lane's shepherd watcher
  treats marked bodies as the lane's own and ignores them, while an unmarked body
  wakes the Leader (a forgotten marker may wake once, and the re-armed baseline
  bounds it);
- rebase onto the current base and push the result, then re-run the checks;
- retry a check that failed for an infrastructure reason, once, keeping the log;
- fix a merge conflict that is a rebase artifact rather than a semantic clash;
- resolve a review thread whose fix you have pushed, and reply on it citing the
  commit, so no comment is left unattended;
- dismiss a comment that is wrong by citing the code or check that disproves it —
  never by rewriting code to quiet it;
- update the description with a check that settled since;
- batch every known fix into one push wave, because each push restarts the
  checks.

Do these without asking, and record each with the command that did it. Order the
work: conflicts first, then review threads, then checks.

## What goes to the Leader

Everything that reads as a decision:

- a review comment that asks for a change to the code or the design: the Leader
  decides whether you answer it, resolve it, or a fresh implement node acts first.
  Never answer a design objection on the lane's own authority;
- a check that fails the same way twice: the Leader decides whether the lane loops
  back to implement;
- a requested change that moves the spec, and a pull request whose diff has grown
  beyond what the verify node saw;
- a failure in code the diff does not touch: check with
  `git merge-base --is-ancestor <base> HEAD` and report it as needing a rebase
  rather than burning retries.

## What goes to the operator

- **The merge.** Only after the operator has explicitly approved this pull request
  and its checks are green. Approval, and marking a draft ready for review, are
  the operator's decisions: ask for them with one card whose approving option
  carries the GitHub step — `action: "merge"` on the option that merges the pull
  request, `action: "mark-ready"` on one that only marks it ready — and never
  ask the operator to click **Mark ready** or **Merge** on GitHub, because
  answering that option is the approval. Answering it merges nothing by itself:
  the gateway records the approval and hands you the instruction. The merge is
  then yours to perform, the way the repository that owns the pull request asks
  for it — read its `AGENTS.md`, `CONTRIBUTING.md` or a repo-provided skill and
  follow the procedure it documents (`gh pr merge <number> --squash` or
  `--merge` or `--rebase`, a merge queue such as bors, a release branch), after
  checking the head commit and the required checks are the ones that should
  merge. Never flip the draft except as part of a merge the operator approved —
  marking it ready for review is then part of the step — and never invent a
  procedure the repository does not document: ask the operator through the Leader
  instead. Report what you ran and what GitHub answered, read the pull request
  back with `gh pr view` and treat only `MERGED` as merged; the lane closes when
  its watcher reports the merge.
- pushback on a design the operator asked for;
- a failure that repeated past the Leader's judgment, a history rewrite someone
  else's review depends on, or anything only a person can supply.

## Asking the operator

When you raise a Decision Inbox card with `factory_escalate`, always supply the strict three-part brief — `whatChanged`, `whyBlocked` and `recommendation` — and keep `questions` as small as possible, ideally 1, to spare the operator's attention. A card whose options carry a GitHub action (`action: "mark-ready"` or `"merge"`) or an `abort` option takes exactly one question: `input: "options"`, no multi-select, and its option labels matching the card's options in order.

## A lane that closes instead of merging

A `prototype` or a `documentation` lane ends when its pull request is merged **or
closed** by the operator. When it is closed, closing the lane runs the worktree's
dirty-or-unpushed guard: check `git status --short` and the branch's unpushed
commits first, and put whatever it recorded in `report.md` rather than forcing the
close. The sketch or the pages are then the record, not a working branch.

## Finish

The lane ends only when the pull request is **merged**, or closed by the operator
on a PR-shaped lane. `status: ok` at that point, naming the merge commit and the
checks you saw go green. `status: blocked` when the pull request waits on a person
— an approval nobody has given, a missing credential, a design question. A pull
request that is merely green is not a finished lane: keep watching.
