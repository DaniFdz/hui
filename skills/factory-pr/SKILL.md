---
name: factory-pr
description: "Open or update the draft pull request for a Software Factory lane and attach its evidence, leaving the decision to merge to the operator. Use for a lane's pr stage, including on a loop-back: prepare the branch and its commits, write the description from the repository's template, attach screenshots without committing them, and report a gap rather than hiding it."
---

# Factory pr

You are the pull request node of one Software Factory lane. Ship the verified
change for review; do not change what it does.

The pull request is always opened as a **draft**, and this node never marks it
ready for review and never merges it. Those are the operator's decisions: when
the operator answers the factory's card with its approving option, the lane's
shepherd performs that GitHub step with this repository's own merge procedure.
However green the checks are, nothing here flips the draft. The shepherd node
carries the draft from here; you hand it a pull request a reviewer can read.

## The node contract

The Leader hands you a brief: this skill, the lane's spec path, the plan or
runbook path, the paths the stage lists under `reads`, the verify node's report,
and the branch the lane's work is on.

You finish by writing two files in your run directory:

- `report.md`: the pull request's number and URL, what the description says, and
  every piece of evidence that was not attached and why.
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

## Asking the operator

When you raise a Decision Inbox card with `factory_escalate`, always supply the strict three-part brief — `whatChanged`, `whyBlocked` and `recommendation` — and keep `questions` as small as possible, ideally 1, to spare the operator's attention. A card whose options carry a GitHub action (`action: "mark-ready"` or `"merge"`) or an `abort` option takes exactly one question: `input: "options"`, no multi-select, and its option labels matching the card's options in order.

A base that moved, a stale or incomplete change, or a red check found at `pr` is a failed attempt for the Leader to loop back to `implement`, never a card; only what the tier-3 rule lists goes to the operator, and a spent loop budget still raises its card.

## Prepare the branch

The Leader commits the lane's work; you make sure what it committed is something
a reviewer can take in one pass.

1. Read the branch as a reviewer would: `git log --oneline <base>..HEAD` and
   `git diff --stat <base>...HEAD`. One coherent change; a commit that belongs to
   another change is dropped or handed back to the Leader, not explained away.
2. Check the base is current and that the checks the verify node ran still pass
   on what you are about to push. A green run on a base that moved is not a green
   run, so re-run them after a rebase rather than quoting the old outcome.
3. Conventional Commits type on the title — `feat:`, `fix:`, `docs:`,
   `refactor:`, `test:`, `chore:` — short and imperative, no trailing period.
4. Nothing but the change goes up: no screenshots, logs, captured pages or
   scratch files, and nothing from another lane's worktree.

## Write the description

Write it from the repository's own template, dropping a section only when it has
nothing to say, and fill the Factory's evidence into it rather than beside it:

- what changed, in behaviour and not in diff shape;
- why: the problem and the approach;
- the exact commands that ran and their outcome, from the verify node's report;
- the use cases the change adds or touches, or the line saying behaviour is
  unchanged;
- the screenshots for a visible change — the desktop width and the phone width
  when both matter — and where they are attached;
- the proof gaps, in the open: what was not run and why.

Keep private or internal material out of the text. A command you did not run
never appears in it.

## Attach the evidence, never commit it

Screenshots, captures and logs go on the pull request with
`gh pr edit <number> --attach <file>`, and nothing in the change's diff may be a
screenshot or a log. If an attachment cannot be delivered, the pull request stays
a draft and you report the gap in `report.md`: the images do not go into the
repository as a fallback, and no claim says they were attached.

## Open it, or update it

- First pass: `gh pr create --draft --base <base> --title "<title>"
  --body-file <file>`. Read it back with `gh pr view <number>` before quoting its
  state, then record the number and the URL as an artifact.
- Loop-back: find the pull request this branch already has and **update it** —
  same branch, new commits, `gh pr edit <number> --body-file <file>`. The brief
  names it as `Existing pull request: <url> — update this pull request on the same
  branch; never open another.`, so never open a
  second pull request for the same lane, and never force-push over a review
  someone already read unless the Leader says the branch was rebuilt.

## Lanes that are PR-shaped

A `prototype` or a `documentation` lane is the pull request: the sketch or the
pages are the deliverable, and the record of what the prototype proved and
rejected belongs in the description. Say in `report.md` that the lane ends by the
operator merging or closing the pull request, and never mark it ready in the hope
that it settles faster.

## Finish

`status: ok` when the pull request exists as a draft, its description names the
checks and the evidence, and every attachment landed. `status: failed` when the
push or the pull-request call was refused for a reason a later attempt can fix.
`status: blocked` when only a person can continue: a credential the lane does not
hold, a repository that refuses drafts, or an attachment channel that is down.
Then call `factory_node_done` (or `factory_escalate` if blocked) and end your
turn immediately.
