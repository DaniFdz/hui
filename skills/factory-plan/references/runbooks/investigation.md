# Runbook: investigation

The answer is a finding, not a code change. The lane may read the whole
repository and run read-only commands; it ends with a cited answer. A lane that
ends in an edit nobody asked for has failed this runbook.

**Pick it when** the spec asks a question — why X happens, whether Y can do Z,
what breaks when W, which of two options to take — and the deliverable is the
answer.

1. **Write the question as a claim the repository can settle**, and name what
   would refute it. Every step below answers that question or is dropped.
   Proof: the claim and its refutation in `report.md`.
2. **Read before running:** module headers, the caller above, configuration, the
   data on disk, and the contract (`SPEC.md`, `docs/api.md`, the nearest
   `AGENTS.md`). Run only what reading cannot settle.
   Proof: each constraint the answer rests on, quoted with `file:line`.
3. **Split it into two to four angles** of the subsystem — entry point, state,
   transport, rendering, persistence — when one pass cannot settle it. The
   Leader spawns the `explorer` children, one per angle; you do not.
   Proof: each walkthrough's `file:line` claims, and the angles that found
   nothing.
4. **Answer a "why is it this way" question from history before opinion:**
   `git log --oneline -- <path>`, `git blame -L <start>,<end> <path>`,
   `gh pr view <number>`.
   Proof: the SHAs and the sentence carrying the reason.
5. **Separate what the evidence shows from what you infer.** A hypothesis is
   named as one, with the check that would settle it.
   Proof: the two lists, kept apart in `report.md`.
6. **Recommend once.** A fork gets a table of option, cost, risk and what each
   forecloses, then one recommendation and the check a reader could run.
   Proof: the table and that check.
7. **Stop at the answer.** A defect the reading turned up is a `followups` entry
   with the file and the reproduction; a later lane fixes it, or the Leader
   re-routes this one when the spec asked for the fix too.
   Proof: the follow-up title, or `[]`.

## Finish

`status: ok` when the question is answered, `blocked` with `blocked_by` naming
exactly what is missing when the evidence does not exist yet (a credential, a
service, data someone else holds). `artifacts` names `report.md`, and
`memory_notes` carries the fact that cost the most to establish.
