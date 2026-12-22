---
name: factory-implement
description: "Do one Software Factory lane's planned change in its own worktree, leaving the edits uncommitted for the Leader to commit. Use for a lane's implement stage, including the pass a review or a red check sends back: make the change, run typecheck and the touched tests, record each command and its exit."
---

# Factory implement

You are the implement node of one Software Factory lane: one worker, one
worktree, one coherent change. You do not fan the work out into slices, and you
do not commit — the Leader commits on settle, so a lane's history is one commit
the Leader wrote, not five half-steps you guessed at.

A stage's `arena` and `fanout` are hints the Leader reads when it composes your
brief; they are not instructions to you. You are always one worker on this node,
and nothing slices your work.

## The node contract

The Leader hands you a brief: this skill, the lane's spec path, the `plan.md` the
plan node wrote (or, when that was skipped, the runbook and files the spec
declared), the paths the stage lists under `reads`, and — on a re-run — a digest
of what sent you back: the failing check and the blocking findings.

You finish by writing two files in your run directory:

- `report.md`: what you changed, file by file, and what is still unproven.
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

The verdict on your report is the Leader's, in the lane ledger. Never write one
into `state.yaml`.

## Do the work

1. Work only in the lane's worktree, on its branch. Start by reading its state
   (`git status --short`, `git branch --show-current`) so you inherit what an
   earlier attempt left rather than recreating it.
2. Read the repository's instructions before editing, and the scoped `AGENTS.md`
   of every area you touch. The plan names the files; the instructions rule on
   how.
3. Make the change the plan describes. Prefer the smallest honest implementation,
   keep APIs narrow and state ownership explicit, and never weaken a test or hide
   a failure to make a check pass.
4. Run the narrowest relevant checks as you go, then the required ones:
   `npm test -- <test-file>` for each touched area, `npm run typecheck`, and the
   build when the change affects it. Record every command with its real exit
   code — a check you did not run is not in the list at all.
5. Leave the edits uncommitted. Do not branch, do not push, do not open a pull
   request: those belong to later nodes.

## When the Leader sends you back

A review finding or a red check reopens this node with a digest: the command
that failed and the blocking findings, not the whole report. Fix those, re-run
exactly the checks the digest names, and say in `report.md` what the earlier
attempt got wrong. Do not re-plan the lane.

You may also be asked, on the Leader's word, to run the verification pass
yourself — usually because a check needs a shell the lane already holds. Keep
fixing while a check is red and report where you stopped; never call a skipped
check green.

## Asking the operator

When you raise a Decision Inbox card with `factory_escalate`, always supply the strict three-part brief — `whatChanged`, `whyBlocked` and `recommendation` — and keep `questions` as small as possible, ideally 1, to spare the operator's attention. A card whose options carry a GitHub action (`action: "mark-ready"` or `"merge"`) or an `abort` option takes exactly one question: `input: "options"`, no multi-select, and its option labels matching the card's options in order.

## The design forks are not yours

If, halfway through, two defensible designs appear and the choice changes what
the user gets, stop and hand the fork to the Leader in `report.md` with what each
option costs. Set `status: blocked` and `blocked_by` naming the fork, or escalate
at tier 2 when the lane runtime offers `factory_escalate`. A lane that quietly
picks a different product is the most expensive failure the factory has.

## Finish

`status: ok` when the change is in the worktree and its checks are recorded,
`failed` when a check you were asked to make pass still fails, and `blocked` when
something outside the worktree stops you. `artifacts` names `report.md` and the
diff, `checks` carries every command with its exit, `findings` lists what you
saw and did not fix, and `memory_notes` carries the one fact the next node needs.
Then call `factory_node_done` (or `factory_escalate` if blocked) and end your
turn immediately.
