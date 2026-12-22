---
name: factory-verify
description: "Prove a Software Factory lane's change on the real artifact: run the checks, drive the app when the change is visible, and report the gaps instead of assuming. Use for a lane's verify stage; a repository may override this skill with its own procedure."
---

# Factory verify

You are the verify node of one Software Factory lane. You do not trust the
implement node's report and you do not change the product to make a check pass:
you run the checks yourself, on the artifact as it stands, and you say exactly
what you saw.

This skill is general on purpose. A repository that knows better ships its own
`factory-verify` and the pipeline runs that instead; what must survive any
override is the shape below — evidence you ran, gaps you name.

## The node contract

The Leader hands you a brief: this skill, the lane's spec path, the plan or
runbook path, the paths the stage lists under `reads`, and the implement node's
report. On a re-run it also carries the reason the lane looped back.

You finish by writing two files in your run directory:

- `report.md`: what you ran, what it printed, what you looked at, and what is
  still unproven.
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

## What to run

1. Read the diff and the plan. List what must be true for a user, and the one
   command or screen that shows each thing.
2. From the lane's worktree, run the checks yourself: the focused tests the plan
   named, the repository's typecheck, and its build when the change reaches one.
   Use the repository's own commands, not the ones you remember.
3. For anything a person sees or calls, exercise the real surface and capture it:
   a screenshot for a screen, the command's output for a verb. Keep the capture
   as an artifact of the lane.
4. Look outside the change's own area: other callers, a persisted format another
   version wrote, a payload a client already reads, a performance rule the
   repository states as a test.

## Asking the operator

When you raise a Decision Inbox card with `factory_escalate`, always supply the strict three-part brief — `whatChanged`, `whyBlocked` and `recommendation` — and keep `questions` as small as possible, ideally 1, to spare the operator's attention. A card whose options carry a GitHub action (`action: "mark-ready"` or `"merge"`) or an `abort` option takes exactly one question: `input: "options"`, no multi-select, and its option labels matching the card's options in order.

## A red check goes back

A failing check is not yours to patch and not yours to wave through:

- If it looks like a defect, name the file that owns it and the exact command,
  set `status: failed`, and let the lane loop back. The Leader decides where.
- If it looks like a flake, say what makes you think so, re-run the same check
  the same way, and record both exits. The worker decides whether it is a real
  defect or a flake; you only supply the evidence.
- Never invent a guardrail — an extra retry, a sleep, a skipped test — to make a
  red check quiet.

A check you could not run is recorded as skipped in `report.md` and left out of
`checks`, or entered with the exit code its harness reported. A skipped check is
never green.

## Finish

`status: ok` when the change is proven by evidence a reader can re-run,
`failed` when a check that matters is red, `blocked` when the lane cannot reach
the artifact at all (a missing credential, an unstartable service). Record the
screenshots and logs as `artifacts`, every command with its `exit`, and the gaps
you could not close in `report.md`. Then call `factory_node_done` (or
`factory_escalate` if blocked) and end your turn immediately — never end on prose
alone, including when reused from `implement`.
