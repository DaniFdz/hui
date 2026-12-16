# Runbook: prototype

A prototype lane is **PR-shaped**: the sketch is not throwaway in `/tmp`, it is
the change under review, and its point is the decision it settles. The lane ends
when its draft pull request is merged or closed by the operator.

**Pick it when** a design, interaction or behaviour question can only be settled
by building it — two layouts to compare, a timing nobody can reason about, an
approach whose shape is unclear. The deliverable is the sketch plus the record of
what it proved and rejected.

1. **Name the decision the sketch exists to settle**, and the two or more options
   it compares. No decision means no prototype: that is `feature.md`.
   Proof: the decision and the options in `report.md`.
2. **Build the cheapest instrument in the lane's worktree**, never outside it:
   one page with inline styles and one script, or one Node script for a timing
   question. Mark it as a prototype where a reader will look — a `prototype/`
   directory, a title, a comment at the top — so nobody mistakes it for shipped
   code.
   Proof: the files list and the command that runs it.
3. **Put the competing variants behind one switcher**, each labelled, so the same
   screen shows every option to the same reviewer.
   Proof: a capture with the switcher visible and the variant names.
4. **Observe the thing being decided, not the code.** Capture each variant at the
   widths that matter, or log the timing, output or render count and paste it.
   Proof: the captures or the log, one per variant.
5. **Write what it proved and what it rejected.** Per variant: the evidence, the
   trade-offs, and the recommendation with its reason. This record is the point of
   the lane; a prototype whose PR body does not say what it decided has shipped a
   sketch and nothing else.
   Proof: the record in `report.md`, ready for the pull-request description.
6. **Keep the checks honest.** A prototype is not a licence to break the build:
   the repository's typecheck and build must still pass, and no test may be
   weakened to let the sketch in.
   Proof: each command with its exit.
7. **Say what the follow-up is.** When the recommendation is to build the real
   thing, that is a `followups` entry naming the option chosen and the file that
   will own it.
   Proof: the follow-up title, or `[]`.
8. **The draft pull request carries the prototype code and the record**, opened by
   the pr node on this lane's branch; the shepherd keeps it alive until it settles.
   The operator decides merge (the option is kept as the record or the seed of the
   follow-up) or close. Closing ends the lane, and the close runs the worktree's
   dirty-or-unpushed guard, so commit or discard the sketch before asking for it.

## Finish

`status: ok` when the sketch runs, the options are captured and the record is
written, `failed` when the build or typecheck is red, `blocked` when the decision
needs an answer only the operator can give.
