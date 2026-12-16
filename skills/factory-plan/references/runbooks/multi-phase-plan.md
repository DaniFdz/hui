# Runbook: multi-phase plan

The work is several coherent changes, and a lane carries exactly one of them.
This lane delivers phase one; the rest travel as follow-ups and become their own
lanes. The plan is still the deliverable, but it is a plan for a split.

**Pick it when** the spec describes work that cannot be one pull request — a
migration with a follow-on, a feature behind a flag then its UI, a stack of
changes where each needs the one below it. When the change is one or two files
with an obvious approach, say so and plan it as `feature.md` or `bug-fix.md`
instead: a plan for that is cost without a decision.

1. **Settle the open questions before writing the plan.** Each one is settled by a
   read, a measurement or a prototype — keep the path and the evidence. A product
   or preference call no run can settle goes to the Leader, which turns it into a
   decision for the operator.
   Proof: each question with what settled it.
2. **Explore per area before deciding the split**, with `explorer` children the
   Leader spawns. Ask for file pointers, conventions and the commands each area
   uses; do not inline dumps.
   Proof: the walkthroughs and the commands they name.
3. **Write the phase list.** One line per phase: what it delivers, the files it
   owns, what proves it, and what it depends on. Phase one is this lane; every
   later phase becomes a `followups` entry with its title, problem, severity and
   files, so the Leader can open it as its own lane.
   Proof: the phase list in `plan.md`, and the same later phases as `followups`.
4. **Check phase one lands alone.** No half-wired path waiting on phase two, no
   flag that must be flipped before the lane is coherent. If phase one cannot
   ship by itself, the split is wrong: re-split rather than widen this lane.
   Proof: the sentence saying what works when this lane merges.
5. **Keep the plan where plans belong.** `plan.md` and `report.md` in the lane's
   run directory, not a committed plan document: what ships as a contract goes
   into the repository's own spec or reference pages, and a run's plan never does.
   Proof: the artifact list.
6. **Name the proof shape for each later phase**, so its lane inherits it: the
   command, the surface, or the number that will show it worked.
   Proof: one line per phase in `memory_notes`.
7. **State the dependency order**, and which phase the lane recommends opening
   first when the Leader gets to it.
   Proof: the ordered list.

## Finish

`status: ok` when the split is written and phase one is scoped to something that
lands alone. Splitting is the Leader's call, so name the split you recommend
rather than performing it: `followups` are the request, the ledger is the answer.
