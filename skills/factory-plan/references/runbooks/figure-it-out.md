# Runbook: figure it out

The fallback. No runbook above fits, and inventing a step list you cannot
justify is worse than naming the shape of the work honestly.

**Pick it when** the spec's work is real but none of the runbooks describes it —
a build system change, a data migration with no behaviour attached, a one-off
operator script, a repository-wide sweep.

1. **Say why no runbook fits**, in one line, in `report.md`. "Not a bug, not a
   feature, not a refactor" is a starting point; name what it actually is.
   Proof: the line, before any step is written.
2. **Find the nearest runbook anyway.** Most odd work is a feature or a bug fix
   with an unusual proof, and following the nearer one beats inventing a method.
   Proof: the runbook you borrowed from and the step you replaced.
3. **Write three to five steps for this lane** — what to read, what to change,
   what proves it — in `plan.md`. This is the one case where the plan carries the
   steps instead of pointing at them.
   Proof: the steps, each with its proof shape.
4. **Decide what proves it before you start.** A hypothesis-driven change needs
   the check that would refute it, run and recorded, not a check chosen after the
   result.
   Proof: the refuting check, run.
5. **Keep the surprise an escalation.** If a step turns out wrong halfway, that is
   the Leader's to decide — a re-plan, a smaller scope, or a stop — not a quiet
   rewrite of the plan mid-flight.
   Proof: the escalation, or the unchanged plan.
6. **Leave the runbook behind:** propose in `followups` the runbook this work
   should have had, so the next lane of this shape does not improvise.
   Proof: the follow-up title, or `[]`.

## Finish

`status: ok` when the steps ran and their proofs are recorded, `failed` when the
refuting check still fails, `blocked` when the first step needs something the lane
cannot reach. `checks` carries every command with its real exit, and
`memory_notes` names what made this work unusual.
